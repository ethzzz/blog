# Docker 路线实验 · 持久化笔记

需要运行 Linux 容器的 Docker Engine，以及支持 `docker compose up --wait` 的 Compose。开发模式使用 Compose Watch，需要 Compose 2.23 或更高版本。

以下命令在解压后的目录运行。公开示例密码仅供本机实验使用。

## 01 · 镜像、容器和端口

用 nginx 镜像练习创建、暂停访问和重新启动同一个容器。

```sh
docker run -d --name docker-lab-web -p 127.0.0.1:18081:80 nginx:1.27-alpine
docker port docker-lab-web
docker stop docker-lab-web
docker start docker-lab-web
docker stop docker-lab-web
docker rm docker-lab-web
```

服务运行时访问 [18081](http://127.0.0.1:18081/)。也可在 Docker Desktop 的 Containers 列表对同一行执行停止和启动。

## 02 · 构建应用镜像

```sh
docker build -t docker-roadmap-notes:local .
docker run -d --rm --name docker-lab-image -p 127.0.0.1:18080:3000 docker-roadmap-notes:local
curl -fsS http://127.0.0.1:18080/health
docker stop docker-lab-image
```

PowerShell 可使用 `curl.exe`。健康接口预期返回 `{"status":"ok"}`。

## 03 · 保留文件数据并按容器名互访

```sh
docker network create docker-lab-net
docker run -d --rm --name docker-lab-notes --network docker-lab-net -p 127.0.0.1:18080:3000 -v docker-lab-notes-data:/app/data docker-roadmap-notes:local
```

在 [笔记页](http://127.0.0.1:18080/) 保存一条笔记。运行以下命令验证容器间通信，然后停止并重建应用容器，刷新页面，应能读到同一条笔记。

```sh
docker run --rm --network docker-lab-net docker-roadmap-notes:local node -e "fetch('http://docker-lab-notes:3000/health').then(r => { if (!r.ok) process.exit(1); return r.text(); }).then(console.log).catch(() => process.exit(1))"
docker stop docker-lab-notes
docker run -d --rm --name docker-lab-notes --network docker-lab-net -p 127.0.0.1:18080:3000 -v docker-lab-notes-data:/app/data docker-roadmap-notes:local
```

离开本节前用 `docker stop docker-lab-notes` 释放端口。用 `docker network rm docker-lab-net` 清理练习网络。命名卷可保留，下次挂载继续使用。

## 04 · Compose 启动应用、MySQL 和 Redis

PowerShell 执行 `Copy-Item .env.example .env`，Bash 执行 `cp .env.example .env`。如果已有配置，直接复用原文件。

```sh
docker compose config --quiet
docker compose up --build --wait
docker compose ps
```

1. 打开 [笔记页](http://127.0.0.1:18080/)，保存一条新笔记。页面显示存储为 MySQL，刷新后 Redis 的读取次数增加。
2. 执行 `docker compose down`，再执行 `docker compose up --wait`。刷新后笔记仍在，读取次数继续增长。
3. 仅需停止服务时执行 `docker compose down`。重置此实验的 MySQL 和 Redis 数据时才加 `--volumes`。

宿主机端口冲突时可修改 `.env` 的 `LAB_PORT`，同时更新浏览器地址。MySQL 用户、口令和表的初始化只在新建数据目录时执行，请在保留旧卷时使用原来的数据库配置。

开发时执行 `docker compose -f compose.yaml -f compose.dev.yaml up --build --watch`。改 `src/index.html` 的标题，看到 Compose 同步并重启应用后刷新页面。退出 Watch 后，可用 `docker compose down` 清理容器并保留数据。
