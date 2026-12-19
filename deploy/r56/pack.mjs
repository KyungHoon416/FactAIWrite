// Build outside the checkout. Copy only approved ZIP records from the
// authenticated handoff, including their original compressed payloads.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { archive, runtimeHash } from '../../scripts/r56-parallel.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url));
const out=resolve(process.argv[2]||'.');
if ((out+sep).startsWith(root)) throw Error('Choose a new private directory outside the repository.');
mkdirSync(out);
const runtime=join(out,'runtime.zip');
// zipfile reads the central directory. Nothing is extracted to the checkout.
const select=String.raw`
import sys,zipfile,hashlib,struct,re,io
blob=open(sys.argv[1],'rb').read()
if hashlib.sha256(blob).hexdigest()!='b777b3be6ee6d70ea10b856355cb2ce0526f1b4ef81969d88b957191f5867d4e':
    raise ValueError('Invalid R56 handoff')
base='HWT_WORK_HANDOFF/hwt_engine_v50/'
with zipfile.ZipFile(io.BytesIO(blob)) as z, open(sys.argv[2],'xb') as f:
    if b"MODEL=ROOT/'models/style_generator_v50'" not in z.read(base+'clre/train_style_generator_v50.py').splitlines():
        raise ValueError('Unknown generator location')
    entries=z.infolist()
    p=z.start_dir
    directory=[]
    for i,item in enumerate(entries):
        n,x,c=struct.unpack_from('<HHH',blob,p+28)
        record=bytearray(blob[p:p+46+n+x+c])
        p+=len(record)
        if not item.filename.startswith(base):continue
        name=item.filename[len(base):]
        if not re.fullmatch(r'clre/(?!train|bench|regression|corpus|__main__|api\.)[\w]+\.(py|json|pt)|models/(?:[\w]+/)?[\w]+\.(json|pt)|r15_experiment/[\w]+\.(json|pt)',name):continue
        struct.pack_into('<I',record,42,f.tell())
        directory.append(record)
        end=entries[i+1].header_offset if i+1<len(entries) else z.start_dir
        f.write(blob[item.header_offset:end])
    start=f.tell()
    f.writelines(directory)
    f.write(struct.pack('<IHHHHIIH',0x06054b50,0,0,len(directory),len(directory),f.tell()-start,start,0))
with zipfile.ZipFile(sys.argv[2]) as z:
    if z.testzip():raise ValueError('Invalid runtime ZIP')
    print(len(z.infolist()),'runtime entries')
`;
execFileSync(process.env.R56_PYTHON||'python3',['-I','-B','-c',select,archive,runtime],{stdio:'inherit'});
const digest=createHash('sha256').update(readFileSync(runtime)).digest('hex');
console.log('runtime SHA-256',digest);
if(digest!==runtimeHash)throw Error('Unexpected release contents');
const scripts=['local','member','networks','paragraphs','parallel','platform','pool','proofreading','service','usage'];
for(const dir of ['scripts','web_starter/static'])mkdirSync(join(out,dir),{recursive:true});
for(const file of [...scripts.map(n=>'scripts/r56-'+n+'.mjs'),'web_starter/static/r56-editor.mjs'])
  copyFileSync(join(root,file),join(out,file));
for(const file of ['Dockerfile','server.mjs','package.json','package-lock.json'])
  copyFileSync(join(root,'deploy/r56',file),join(out,file));
