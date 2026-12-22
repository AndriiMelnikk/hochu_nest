#=========================================================================#
# Шукаю: nginx -> Docker-контейнери (web 127.0.0.1:3100, api 127.0.0.1:3101)
# Hestia proxy template "shukayu". Джерело: shukayu_nest/deploy/hestia/
#=========================================================================#

server {
	listen      %ip%:%proxy_port%;
	server_name %domain_idn% %alias_idn%;
	error_log   /var/log/%web_system%/domains/%domain%.error.log error;
	access_log  /var/log/%web_system%/domains/%domain%.log combined;

	include %home%/%user%/conf/web/%domain%/nginx.forcessl.conf*;

	client_max_body_size 12m;

	location ~ /\.(?!well-known\/) {
		deny all;
		return 404;
	}

	# Вхід в адмінку: не більше 5 спроб на хвилину з однієї IP (+5 запасу)
	location = /api/admin-session {
		limit_req          zone=shukayu_login burst=5 nodelay;
		limit_req_status   429;
		proxy_pass         http://127.0.0.1:3100;
		proxy_http_version 1.1;
		proxy_set_header   Connection "";
		proxy_set_header   Host $host;
		proxy_set_header   X-Real-IP $remote_addr;
		proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header   X-Forwarded-Proto $scheme;
	}

	location = /backend/api/admin/auth/login {
		limit_req          zone=shukayu_login burst=5 nodelay;
		limit_req_status   429;
		proxy_pass         http://127.0.0.1:3101/api/admin/auth/login;
		proxy_http_version 1.1;
		proxy_set_header   Connection "";
		proxy_set_header   Host $host;
		proxy_set_header   X-Real-IP $remote_addr;
		proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header   X-Forwarded-Proto $scheme;
	}

	# Бекенд (Nest) на тому ж домені: /backend/api/... -> 127.0.0.1:3101/api/...
	location /backend/ {
		# Загальна стеля з однієї IP: захист від заливання запитами (точні ліміти — у самому API)
		limit_req          zone=shukayu_api burst=60 nodelay;
		limit_req_status   429;
		proxy_pass         http://127.0.0.1:3101/;
		proxy_http_version 1.1;
		proxy_set_header   Connection "";
		proxy_set_header   Host $host;
		proxy_set_header   X-Real-IP $remote_addr;
		proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header   X-Forwarded-Proto $scheme;
		proxy_read_timeout 120s;
	}

	location /backend/socket.io/ {
		proxy_pass         http://127.0.0.1:3101/socket.io/;
		proxy_http_version 1.1;
		proxy_set_header   Upgrade $http_upgrade;
		proxy_set_header   Connection "upgrade";
		proxy_set_header   Host $host;
		proxy_set_header   X-Real-IP $remote_addr;
		proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header   X-Forwarded-Proto $scheme;
		proxy_read_timeout 3600s;
	}

	# Статика Next (імена з хешем — кешуємо надовго)
	location /_next/static/ {
		proxy_pass http://127.0.0.1:3100;
		expires    365d;
		access_log off;
	}

	# Фронтенд (Next)
	location / {
		proxy_pass         http://127.0.0.1:3100;
		proxy_http_version 1.1;
		proxy_set_header   Connection "";
		proxy_set_header   Host $host;
		proxy_set_header   X-Real-IP $remote_addr;
		proxy_set_header   X-Forwarded-For $proxy_add_x_forwarded_for;
		proxy_set_header   X-Forwarded-Proto $scheme;
		proxy_set_header   X-Forwarded-Host $host;
		proxy_read_timeout 60s;
	}

	include %home%/%user%/conf/web/%domain%/nginx.conf_*;
}
