FROM php:8.3-apache
ENV PORT=8080
WORKDIR /srv/app
COPY web_starter/payment/ web_starter/payment/
COPY deploy/pg-apache/ deploy/pg-apache/
RUN set -eu; \
    php -r 'foreach (["curl","openssl","iconv","ctype"] as $ext) if (!extension_loaded($ext)) exit(1);'; \
    for f in web_starter/payment/*.php deploy/pg-apache/*.php deploy/pg-apache/public/*.php; do php -l "$f"; done; \
    echo 'Listen 8080' > /etc/apache2/ports.conf; \
    cp deploy/pg-apache/site.conf /etc/apache2/sites-available/000-default.conf; \
    printf '%s\n' 'display_errors=Off' 'log_errors=Off' 'expose_php=Off' 'enable_post_data_reading=Off' 'file_uploads=Off' 'max_execution_time=80' > "$PHP_INI_DIR/conf.d/payments.ini"; \
    apache2ctl configtest
EXPOSE 8080
