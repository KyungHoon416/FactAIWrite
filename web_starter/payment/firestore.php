<?php
declare(strict_types=1);

// Only the PHP payment worker holds the transaction. Never call the PG inside atomic().
final class StoreFailure extends RuntimeException {}
final class CommitUncertain extends RuntimeException {}

final class Firestore
{
    private string $root;
    private string $base;
    private string $token;
    private ?string $tx = null;
    private array $writes = [];

    public function __construct(string $project, string $emulator)
    {
        if (!preg_match('/^[a-z0-9-]{3,63}$/D', $project)) {
            throw new StoreFailure();
        }
        $this->root = "projects/$project/databases/(default)/documents";
        if ($emulator !== '') {
            if (!str_starts_with($project, 'demo-') ||
                !preg_match('/^(127\.0\.0\.1|localhost):[0-9]{1,5}$/D', $emulator)) {
                throw new StoreFailure();
            }
            $this->base = "http://$emulator/v1/";
            $this->token = 'owner';
        } else {
            if (str_starts_with($project, 'demo-')) {
                throw new StoreFailure();
            }
            $this->base = 'https://firestore.googleapis.com/v1/';
            $ch = curl_init('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token');
            curl_setopt_array($ch, [CURLOPT_HTTPHEADER => ['Metadata-Flavor: Google'],
                CURLOPT_PROXY => '', CURLOPT_TIMEOUT => 3, CURLOPT_RETURNTRANSFER => true]);
            $reply = curl_exec($ch);
            if (!$reply || curl_getinfo($ch, CURLINFO_RESPONSE_CODE) !== 200) {
                throw new StoreFailure();
            }
            $this->token = json_decode($reply, true, 8, JSON_THROW_ON_ERROR)['access_token'] ?? '';
            if (!$this->token) {
                throw new StoreFailure();
            }
        }
    }

    private function request(string $path, ?array $payload = null, bool $optional = false): ?array
    {
        $ch = curl_init($this->base.$this->root.$path);
        curl_setopt_array($ch, [
            CURLOPT_HTTPHEADER => ['Authorization: Bearer '.$this->token, 'Content-Type: application/json'],
            CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 8, CURLOPT_RETURNTRANSFER => true,
            CURLOPT_PROXY => '', CURLOPT_FOLLOWLOCATION => false,
        ]);
        if ($payload !== null) {
            curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode((object)$payload, JSON_THROW_ON_ERROR));
        }
        $body = curl_exec($ch);
        $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
        if ($optional && $status === 404) {
            return null;
        }
        $decoded = is_string($body) ? json_decode($body, true) : null;
        if ($status === 409 && ($decoded['error']['status'] ?? '') === 'ABORTED') {
            throw new StoreFailure('aborted', 409);
        }
        if ($path === ':commit' && ($status === 0 || $status === 408 || $status >= 500 ||
                ($status === 200 && !isset($decoded['commitTime'])))) {
            // The write may already have committed. Do not replay it or initiate a blind refund.
            throw new CommitUncertain();
        }
        if ($status !== 200 || !is_array($decoded)) {
            throw new StoreFailure('store', $status === 409 ? 400 : $status);
        }
        return $decoded;
    }

    private static function encode(mixed $v): array
    {
        return match (true) {
            $v instanceof DateTimeInterface => ['timestampValue' => $v->format('Y-m-d\TH:i:s.uP')],
            is_int($v) => ['integerValue' => (string)$v],
            is_bool($v) => ['booleanValue' => $v],
            is_string($v) => ['stringValue' => $v],
            is_null($v) => ['nullValue' => null],
            is_float($v) => ['doubleValue' => $v],
            is_array($v) && array_is_list($v) => ['arrayValue' => ['values' => array_map(self::encode(...), $v)]],
            is_array($v) => ['mapValue' => ['fields' => array_map(self::encode(...), $v)]],
            default => throw new StoreFailure(),
        };
    }

    private static function decode(array $v): mixed
    {
        return match (array_key_first($v)) {
            'timestampValue' => new DateTimeImmutable($v['timestampValue']),
            'integerValue' => (int)$v['integerValue'],
            'mapValue' => array_map(self::decode(...), $v['mapValue']['fields'] ?? []),
            'arrayValue' => array_map(self::decode(...), $v['arrayValue']['values'] ?? []),
            'stringValue', 'booleanValue', 'doubleValue' => reset($v),
            default => null,
        };
    }

    private function path(string $collection, string $id): string
    {
        if (!preg_match('/^[A-Za-z0-9_-]+$/D', $collection) || $id === '' || $id === '.' || $id === '..'
            || str_contains($id, '/') || strlen($id) > 1500) {
            throw new StoreFailure();
        }
        return "/$collection/$id";
    }

    public function get(string $collection, string $id): ?array
    {
        $path = $this->path($collection, $id);
        if ($this->tx !== null) {
            $rows = $this->request(':batchGet', ['documents' => [$this->root.$path], 'transaction' => $this->tx]);
            if (!isset($rows[0]['missing']) && !isset($rows[0]['found'])) {
                throw new StoreFailure();
            }
            $doc = $rows[0]['found'] ?? null;
        } else {
            $doc = $this->request("/$collection/".rawurlencode($id), null, true);
        }
        return $doc === null ? null : array_map(self::decode(...), $doc['fields'] ?? []);
    }

    public function write(string $collection, string $id, ?array $data, string $mode = 'set'): void
    {
        $name = $this->root.$this->path($collection, $id);
        $write = $data === null ? ['delete' => $name] :
            ['update' => ['name' => $name, 'fields' => array_map(self::encode(...), $data)]];
        if ($mode === 'create') {
            $write['currentDocument'] = ['exists' => false];
        } elseif ($mode === 'update') {
            $write['updateMask'] = ['fieldPaths' => array_keys($data)];
            $write['currentDocument'] = ['exists' => true];
        }
        if ($this->tx === null) {
            $this->request(':commit', ['writes' => [$write]]);
        } else {
            $this->writes[] = $write;
        }
    }

    public function atomic(callable $run): mixed
    {
        if ($this->tx !== null) {
            throw new LogicException('nested transaction');
        }
        for ($attempt = 0; ; $attempt++) {
            $this->writes = [];
            $this->tx = $this->request(':beginTransaction', [])['transaction'] ?? throw new StoreFailure();
            try {
                $result = $run();
                if ($this->writes) {
                    $this->request(':commit', ['transaction' => $this->tx, 'writes' => $this->writes]);
                } else {
                    $this->request(':rollback', ['transaction' => $this->tx]);
                }
                return $result;
            } catch (CommitUncertain $e) {
                throw $e;
            } catch (Throwable $e) {
                try {
                    $this->request(':rollback', ['transaction' => $this->tx]);
                } catch (Throwable) {}
                if (!($e instanceof StoreFailure) || $e->getCode() !== 409 || $attempt >= 3) {
                    throw $e;
                }
                usleep(random_int(10000, 50000) * ($attempt + 1));
            } finally {
                $this->tx = null;
                $this->writes = [];
            }
        }
    }

    public function query(string $collection, array $filters, int $limit, ?array $cursor = null): array
    {
        $conditions = [];
        foreach ($filters as [$field, $op, $value]) {
            $conditions[] = ['fieldFilter' => ['field' => ['fieldPath' => $field], 'op' => $op,
                'value' => self::encode($value)]];
        }
        $q = ['from' => [['collectionId' => $collection]], 'limit' => $limit,
            'where' => count($conditions) === 1 ? $conditions[0] :
                ['compositeFilter' => ['op' => 'AND', 'filters' => $conditions]]];
        if ($collection === 'paymentOrders') {
            $q['orderBy'] = [
                ['field' => ['fieldPath' => 'createdAt'], 'direction' => 'DESCENDING'],
                ['field' => ['fieldPath' => '__name__'], 'direction' => 'DESCENDING'],
            ];
            if ($cursor) {
                $q['startAt'] = ['before' => false, 'values' => [self::encode($cursor[1]),
                    ['referenceValue' => $this->root.$this->path($collection, $cursor[0])]]];
            }
        }
        $out = [];
        foreach ($this->request(':runQuery', ['structuredQuery' => $q]) as $row) {
            if (isset($row['document'])) {
                $doc = $row['document'];
                $out[basename($doc['name'])] = array_map(self::decode(...), $doc['fields'] ?? []);
            }
        }
        return $out;
    }
}
