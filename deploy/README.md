# 部署国旗护卫队管理平台

根目录的 `docker compose up --build -d` 可在本机启动带演示账号的实例。访问 `http://localhost:5173` 即可体验。学校正式使用时，请在装有 Git、Bash、Python 3.10+、Docker 和 Compose 插件的 Linux 服务器上按以下步骤部署。

如果本机的 5173 端口已占用，可将根目录的 `.env.example` 复制为 `.env`，设置 `FLAG_WEB_PORT=5180`，再运行相同的启动命令。此时演示网站地址为 `http://localhost:5180`，默认的邮件链接也会使用新端口。

## 首次部署

1. 在服务器上克隆公开仓库，或解压源码包，进入包含 `apps/` 和 `deploy/` 的项目根目录。
2. 为网站准备域名，将其解析到服务器，开放 TCP 80 和 443。生产编排由 Caddy 接收访问并处理 HTTPS。API 和数据库在 Docker 内部通信。
3. 将下例中的域名、管理员账号、学期名称和日期替换为本队信息。首次启动需要空的专用数据库卷。

```bash
python3 deploy/prepare-env.py \
  --site https://guard.example.org \
  --admin-username teamadmin \
  --admin-name '系统管理员' \
  --semester-name '示例学年秋季学期' \
  --semester-start 2026-09-01 \
  --semester-end 2027-01-31 \
  --public
bash deploy/start.sh --build
```

生成器会创建权限为 `600` 的 `deploy/.env.production`，其中包含随机数据库密码、JWT 密钥和管理员临时密码。生成器只创建新文件。若先在服务器本机验收，可将 `--site` 设为 `http://localhost` 并省略 `--public`。准备对外开放时，在配置文件中将 `SITE_ADDRESS` 和 `WEB_ORIGIN` 改为实际 HTTPS 地址，将 `BIND_IP` 改为 `0.0.0.0`，再运行启动脚本。

## 首次登录与邮件

用浏览器打开实际部署地址，或先用 `curl -fsS https://guard.example.org/api/health` 检查 API，命令里的域名同样需要替换。用配置文件中的临时密码登录管理员账号，完成改密，核对学期和组织设置。将配置里的 `BOOTSTRAP_ADMIN_PASSWORD` 留空，再运行 `bash deploy/start.sh --no-build`。这套生产配置只在空库初始化时创建管理员。在线用户手册位于 `/manual`。

邮件默认关闭。启用前，按服务商要求取得本队发件邮箱的 SMTP 凭据，在服务器配置文件中填写 `MAIL_ENABLED=true`、`MAIL_HOST`、`MAIL_PORT`、`MAIL_USER` 和 `MAIL_AUTH_CODE`。本应用支持 465（TLS）和 587（STARTTLS）。`MAIL_PUBLIC_URL` 可设为队员访问网站的 HTTPS 地址。运行 `bash deploy/start.sh --no-build` 应用修改，并先用自己的地址验证投递。

内置反向代理允许约 12 MB 的 API 请求，邮件图片的合计硬上限为 11 MiB。如果站点前还有一层代理，请为邮件上传请求保留至少 12 MiB 的请求体空间。

## 备份、恢复和更新

### v0.3.0 升级注意事项

1. 从 v0.2.0 升级时，API 首次启动会依次应用 086–096 号迁移。请保留原配置和数据库备份，并先在隔离数据库副本中验证升级。演练时关闭邮件投递，不要让演练服务连接正式数据库。
2. 升级前核对未封账任务的参加名单、未登记人次和异常出勤。首次启用任务自动处理时会复制既有训练的两段等待时间。自动检查从场次当日结束起算，已到期的任务会补齐未登记人员的正常出勤，保留已登记的考勤。两段时间均已到期且无待审批请假或销假时，可在同一轮封账计分。没有大小类别和指定名单的旧任务仍由负责人手动处理。
3. 升级后到「系统设置 → 考勤自动处理」复核训练与任务各自的时限。保存时限会立即检查对应场次。随后核对计分规则、志愿时长导出范围、预约邮件和职务权限。
4. 如需调整分值，先核对影响范围。保存制度会重算进行中和结算复核中学期的相关记录。已结算学期需单独预览并确认生成重算版本。

### 备份与恢复

```bash
bash deploy/backup.sh
bash deploy/restore-new-database.sh /absolute/path/to/backup.dump flag_restore_trial
```

备份文件和 SHA-256 校验文件保存在 `deploy/backups/`。邮件通知的图片原件随通知存入 PostgreSQL，完整数据库备份会一并保存图片、账号和业务记录。请将备份另外保存到受保护的存储。恢复命令创建一个新的演练数据库，随后可以核对数据。需要切换业务库时，在验证恢复结果后修改 `POSTGRES_DB` 并重建服务。

升级前备份数据库，保留当前版本及配置。在独立目录准备新版本，将原 `.env.production` 安全复制到新版本的 `deploy/`，保留项目名、数据库卷名、数据库凭据及 JWT 密钥。再次运行 `bash deploy/start.sh --build`，API 启动时会应用新迁移。涉及不兼容数据库迁移的回退需要使用升级前备份。

从已提交的版本制作源码包时，可在 Windows 的 PowerShell 运行 `./scripts/package-deployment.ps1`。脚本通过 `git archive HEAD` 打包当前提交并生成 SHA-256 校验文件，输出位于 `deployment-packages/`。
