# Flag-Public · 国旗队队务管理平台

供高校国旗队自行部署的队务网站。队员可以在电脑或手机上查排期、请假、申请借用物资；分队长、后勤组和队务管理员按各自权限办理审批、登记考勤和管理库存。

## 在本机试用

安装带 Compose 的 Docker，在终端运行以下命令。

```sh
git clone https://github.com/XuRiddle/Flag-Public.git
cd Flag-Public
docker compose up -d --build
```

打开 [本地网站](http://localhost:5173)。登录页可以直接选择演示身份，也可以使用下列账号。演示密码均为 `DemoOnly-1234`。

| 账号 | 可以体验的流程 |
| --- | --- |
| `reserve001` | 队员查看排期、请假与借用物资 |
| `captain001` | 分队长查看本分队、处理队务 |
| `logisticslead001` | 后勤组长管理库存、借出与归还 |
| `command001` | 管理员审核注册、维护队伍和学期 |

首次启动会创建 PostgreSQL 数据卷和演示数据。页面内的「用户手册」可按角色查阅操作说明。运行 `docker compose down` 可停止本地服务并保留数据。

## 为自己的队伍部署

正式部署使用独立数据库，由部署脚本为首位管理员生成随机初始密码。请先准备本队域名、初始管理员账号和学期起止日期，再按步骤部署并备份。[生产部署指南](deploy/README.md)

- **人员与权限**　支持注册审核、花名册导入、队员资料、学期换届和分队职务。
- **训练与考勤**　支持训练、任务、备赛小组、冲突检查、请销假、考勤和学期结算。
- **物资与通知**　支持分类库存、借还审批、催还和队务通知。需发送邮件时，由各队配置自己的 SMTP 账号。
- **书院与计分**　公开版预设「第一书院」至「第六书院」，可按学期设置志愿时长和计分系数。书院名称同时用于界面、后端校验和数据库约束。需要改名的队伍应同步调整这三处；已录入数据的实例还需要新增迁移来更新已有记录。[前端书院列表](apps/web/src/colleges.ts) · [计分策略](apps/api/src/volunteer-policy.ts) · [数据库迁移](apps/api/db/migrations)

## 源码开发

前端使用 Vue 3、TypeScript 和 Vite，后端使用 NestJS 和 PostgreSQL。使用 Node.js 22 的维护版本及 npm，在仓库根目录运行以下命令。

```sh
npm ci --prefix apps/api
npm ci --prefix apps/web
npm run build
npm test
```

接口与数据库迁移位于 `apps/api`，页面和在线手册位于 `apps/web`。数据库端到端测试的命令是 `npm run test:e2e --prefix apps/api`。请使用独立的本地 PostgreSQL 测试实例，监听 `127.0.0.1:5432`，通过 `POSTGRES_USER` 和 `POSTGRES_PASSWORD` 提供测试账号。测试会创建临时数据库和角色，因此账号需要 `CREATEDB` 和 `CREATEROLE` 权限。

## 许可证

源码按 MIT 许可证发布。友校可以自行部署、修改和再发布，分发时请保留版权与许可声明。[MIT 许可证](LICENSE)
