# Group OA System

某某集团 OA 办公系统的公开源码版。包含经营总览、项目与合同管理、发票与款项台账、审批和复核、投标管理、组织权限、个人空间及 Android 客户端源码。

[下载源码 ZIP](https://github.com/liuyanfei860908/Group-OA-System/archive/refs/heads/main.zip)

## 操作说明

登录后从右上角账号菜单打开「帮助」，网页版可打印手册。也可查看[操作手册源码](src/help/guide.html)。

- 在「投标管理 → 标书制标」选择标包，设置格式、导入原件、确认目录并逐章编制。回退前请核对提示中将清除的内容。
- 在「标库资料」选择分类，输入部分名称、单位、编号或型号。多个关键词用空格分隔。
- 管理员可在「系统版本维护」分别查看电脑端更新和安卓发布记录。在「模型与智能体接入」配置模型或按账号权限签发智能体令牌。

## 页面预览

以下截图由公开版在浏览器中使用虚构数据生成。手机页面采用 Android 客户端布局，功能入口随账号权限变化。

### 电脑端 · 经营总览

![经营总览中的合同金额、回款进度和分公司收付趋势](assets/screens/desktop.jpg)

### 手机端

| 登录 | 经营总览 | 全部菜单 | 项目台账 · 深色主题 |
| --- | --- | --- | --- |
| ![登录](assets/screens/login.jpg) | ![经营总览](assets/screens/dashboard.jpg) | ![全部菜单](assets/screens/menu.jpg) | ![项目台账](assets/screens/projects.jpg) |

## 1.0.9 更新

- 手机端新增底部快捷导航、折叠筛选、卡片式台账及单列表单。
- Android 支持应用内更新、未读和待办角标、前台大致位置授权。消息诊断仅向平台管理员开放。
- 同一账号可同时使用一个浏览器会话和一个 App 会话。手机浏览器和电脑浏览器共用浏览器名额。
- 台账删除前展示影响范围，确认后执行。

## 本地启动

使用 Docker 和 Docker Compose，在独立目录和全新数据卷中运行。首次启动会初始化数据库，切勿连接现有业务库。

1. 复制 `.env.example` 为 `.env`。
2. 为 `POSTGRES_PASSWORD`、`APP_DB_PASSWORD`、`BOOTSTRAP_ADMIN_PASSWORD` 分别设置独立的随机强密码，建议使用 32 位以上随机字母和数字。可调整 `BOOTSTRAP_ADMIN_USERNAME`。
3. 执行 `docker compose up -d --build`，用 `docker compose ps` 查看服务状态。
4. 打开 http://127.0.0.1:8080 并用初始化管理员账号登录。通过右上角的帮助入口阅读操作手册。
5. 使用 `docker compose down` 停止本地服务并保留数据卷。

## 开发与测试

- 标书编辑器源码位于 `scripts/bid-office`，修改后在该目录执行 `npm ci` 和 `npm run build`，将生成的网页资源及第三方声明放入 `public/bid-office`。
- 本机连接器使用示例域名 `oa.example.com`。部署前请统一替换客户端、连接器和服务端的示例域名，并重新核对下载包校验值。

- Node.js 22.12 或更高版本，PostgreSQL 17。使用 `npm ci` 安装锁定的依赖，执行 `npm test` 运行测试。数据库集成测试仅可配置独立测试库，未配置时自动跳过。
- `public` 存放网页，`src` 存放后端、数据库结构及帮助文档，`scripts` 和 `deploy` 提供运维工具。
- Android 构建需要 JDK、Android SDK 36 和 Build Tools 36.0.0。请先替换示例域名、包名和对应目录，配置自己的签名密钥及口令文件，运行 `ANDROID_VERSION_CODE=10 ANDROID_VERSION_NAME=1.0.9 bash android/build.sh` 构建。将包名与签名证书 SHA-256 填入 `src/android-app.json` 后再使用安装包发布功能。
- 邮箱、外部通知、模型服务和存储需自行配置。请勿提交真实环境配置、密钥、个人资料、附件、日志或数据库备份。

本仓库未附带业务库、生产配置、签名安装包或内部开发历史。第三方代码声明见 [tender-workflow.LICENSE](src/tender-workflow.LICENSE)。

## 支持项目

如果这个项目对你有帮助，欢迎点亮 Star，或使用微信扫码自愿打赏。感谢你的支持！

<img src="assets/wechat-support.png" width="224" alt="微信打赏二维码">
