# Vibebooth 架构说明

> 对应代码版本：平台本体（含模块安装器、用户与菜单权限）。模块在各自的仓库里，不属于本仓库；下文用两个假想的模块 `notes`（记事）和 `contacts`（通讯录）举例。代码里的服务、路由、登录流程有变化时，要同步更新本文档。模块开发规范见 [docs/module-spec.md](docs/module-spec.md)，门户主题规范见 [docs/theme-spec.md](docs/theme-spec.md)。

## 一句话总结

整个平台由 8 个常驻的小程序（平台本体）加上若干个模块组成，每个程序都跑在自己的 Docker 容器里。浏览器只和其中的网关 Traefik 打交道，由网关按网址把请求转给后面对应的程序。模块由安装器单独安装和卸载，平台本体和其他模块不用重启。

从外到里一共四层，每一层都装在上一层里面：

1. **Windows**：你的电脑，浏览器和代理软件运行在这一层。
2. **WSL（Ubuntu）**：Windows 里的一个轻量 Linux 虚拟机。Docker 只能原生运行在 Linux 上，所以需要它。
3. **Docker**：装在 Ubuntu 里的后台服务，负责下载、创建、启动和停止容器。
4. **容器**：平台本体的 8 个程序和每个模块的前端、后端，一个程序一个容器，彼此隔离。

在 Windows 浏览器里打开 `localhost:8080` 能访问到容器，是因为两次转发：WSL 把 Ubuntu 里监听的端口转给 Windows，Docker 再把 Ubuntu 的 8080 端口转给网关容器。

## 整体结构

```mermaid
flowchart TB
    browser["浏览器（Windows）<br/>localhost:8080"]
    subgraph docker["Docker（运行在 WSL 的 Ubuntu 里）· 内部网络 platform"]
        subgraph base["平台本体 · Compose 项目 home-platform"]
            traefik["traefik 网关<br/>按网址前缀转发；转给模块前先请 core 校验登录和菜单权限"]
            socket["socket-proxy<br/>只读，供 traefik 读标签"]
            portal["portal 门户<br/>登录、应用、标签栏、自带应用<br/>路径 /"]
            core["core 平台核心<br/>登录、校验、发令牌、人员、账号与菜单权限<br/>/api/platform/"]
            installer["installer 安装器<br/>校验模块包、启动和卸载模块<br/>/api/platform/installer/"]
            iproxy["installer-proxy<br/>可写，只给安装器用"]
            bproxy["build-proxy<br/>只放行模块镜像的构建，给有构建特权的模块用"]
            pg[("postgres 数据库<br/>人员、账号、会话、菜单授权 · 卷 pgdata")]
            mods[("卷 modules-data<br/>已安装模块的清单和图标")]
        end
        subgraph modules["模块 · 每个一个 Compose 项目 mod-&lt;id&gt;，由安装器启动"]
            notes["mod-notes<br/>/apps/notes/ · /api/notes/<br/>卷 mod-notes_data"]
            contacts["mod-contacts<br/>/apps/contacts/ · /api/contacts/<br/>卷 mod-contacts_data"]
        end
    end
    browser -- "端口 8080" --> traefik
    traefik --> socket
    traefik --> portal
    traefik --> core
    traefik --> installer
    traefik --> notes
    traefik --> contacts
    core --> pg
    core -. "每 5 秒扫描" .-> mods
    installer --> mods
    installer --> iproxy
    modules -. "只有声明了构建特权的模块后端" .-> bproxy
    iproxy -. "创建、删除容器" .-> modules
    notes == "对外接口 /api/contacts/ext/v1/<br/>内部网络直连" ==> contacts
```

只有 traefik 对外开放了端口（8080）。其他容器不对外暴露端口，它们在 Docker 的内部网络 `platform` 里用服务名互相访问，模块容器也接在这个网络上。模块后端向 core 获取公钥，用来确认令牌确实是 core 签发的（图里省略了这些线）。粗线表示一个模块的后端直接调用另一个模块的对外接口，不经过网关，见下文“模块之间怎么通信”。

## Docker 的六个概念

用"做菜"打个比方：

| 概念 | 是什么 | 比喻 | 在本项目里 |
| --- | --- | --- | --- |
| 镜像（image） | 打包好的程序加上它运行所需的系统文件，只读 | 预制菜料包 | `postgres:17-alpine` 是直接下载的；`core`、`portal` 是用各自的 `Dockerfile` 现场构建的 |
| 容器（container） | 镜像运行起来之后的一个实例 | 拆开料包做出来的菜 | `docker compose ps` 列出平台本体的 8 个，`docker ps` 还能看到 `mod-` 开头的模块容器 |
| Dockerfile | 说明怎样从源码构建镜像的脚本 | 菜谱 | `core/Dockerfile`：先用 Go 编译，再把编译结果放进一个很小的 alpine 系统 |
| Compose | 用一个文件描述多个容器以及它们的关系，一条命令就能全部启动 | 整桌菜的菜单 | 根目录 `docker-compose.yml` 是平台本体；每个模块有自己的 `compose.yaml`，由安装器作为独立项目 `mod-<id>` 启动 |
| 网络（network） | 容器之间的内部局域网，容器之间用服务名互相访问 | 厨房里的传菜口 | 在 `platform` 网络里，`core` 用 `postgres:5432` 就能连上数据库，`notes-backend` 用 `contacts-backend:8000` 就能连上另一个模块 |
| 卷（volume） | 容器之外保存数据的地方，容器删掉后数据还在 | 冰箱 | `pgdata` 存数据库数据，`core-data` 存登录令牌的签名密钥（`jwt.pem`）和壁纸（`wallpapers/` 下），`modules-data` 存已安装模块的清单和门户主题（`.themes/` 下）；模块的卷带项目前缀，例如 `mod-notes_data` 存 notes 模块的 SQLite 数据库文件 |

所以 `docker compose down` 只是把"菜"倒掉，"冰箱"里的数据还在；加上 `-v` 才会连冰箱一起清空。卸载模块也一样，默认保留它的卷，勾选“同时删除数据”才会删。

## 各个服务负责什么

前 8 个是平台本体，定义在 `docker-compose.yml` 里；后面是模块，每个模块在自己的仓库里开发，容器定义在模块仓库的 `compose.yaml` 里，打成模块包后由安装器安装。

| 服务 | 是什么 | 职责 |
| --- | --- | --- |
| `traefik` | 网关（现成软件） | 唯一对外的入口（8080 端口），按网址前缀把请求转给对应服务；转给模块之前，先问 `core` 这个人登录了没有、有没有这个页面的菜单权限 |
| `socket-proxy` | Docker 接口的门卫（现成软件） | Traefik 通过读取容器列表来发现路由规则；socket-proxy 只开放"读容器列表"这一项权限，不把整个 Docker 的控制权交出去 |
| `postgres` | 数据库（现成软件） | 存放人员、账号、密码哈希、登录会话和按人的菜单授权 |
| `core` | 平台核心（自己写的 Go 代码） | 处理登录和登出；替网关校验登录状态和菜单权限；给模块签发 5 分钟有效的令牌；管理人员和账号，并通过对外接口把人员名单提供给模块；每 5 秒扫描一次 `modules-data` 卷里的模块清单，生成应用列表；发已安装主题的文件 |
| `portal` | 门户（自己写的 React 代码，由 nginx 提供） | 游客应用列表、登录页和标签栏，以及平台自带的“联系人”“应用管理”“设置”“统计”等应用；具体入口按账号权限显示 |
| `installer` | 模块安装器（自己写的 Go 代码） | 校验上传的模块包，导入镜像，以独立的 Compose 项目启动模块，并把清单写进 `modules-data` 卷；也负责卸载，以及安装、卸载门户主题。只有有“应用管理”权限的人能调用（管理员总有） |
| `installer-proxy` | 安装器专用的 Docker 门卫（现成软件） | 开放创建、删除容器、镜像、网络、卷的权限，只接在安装器所在的内部网络上 |
| `build-proxy` | 构建代理（自己写的 Go 代码） | 给声明了 `docker-build` 特权的模块（例如构建器）用的 Docker 门卫：逐个检查请求，只放行构建 `vb-` 开头的模块镜像，以及查看、打标签、导出、删除这些镜像和清理构建缓存；碰不到容器和平台自己的镜像。只接在内部网络 `platform-build` 上 |
| `<id>-frontend` / `<id>-backend` | 模块（各自的仓库，技术栈自选） | 模块 `<id>` 的页面 `/apps/<id>/` 和接口 `/api/<id>/`；后端用 `core` 公开的公钥校验令牌，从而知道是谁在访问 |

## 一次完整访问的过程

以"打开网页 → 登录 → 点开 notes 应用"为例。每一步的请求都先到 Traefik，再由它按网址分发：

1. **打开 `localhost:8080`**：网址不以 `/api/` 开头，Traefik 把请求转给 `portal`，浏览器拿到门户页面。页面再请求 `/api/platform/me`，向 `core` 询问当前用户是谁；如果还没登录，就显示登录页。
2. **登录**：页面把邮箱（旧账号用用户名）、密码和是否记住登录状态发到 `/api/platform/auth/login`。`core` 核对密码，创建会话时锁定账号行并复核已校验的密码摘要，再设置 `hp_session`。勾选记住时用持久 Cookie，未勾选时用浏览器会话 Cookie。服务端会话 7 天不用就过期，在用会自动续期，从登录算起最长 30 天。

登录页直接提供账号注册入口，`POST /api/platform/auth/register` 接收账号、密码和选填邮箱。邮箱作为未验证的联系方式独立存储，规范化后唯一；登录只按账号名和密码校验。原来用邮箱作为账号标识的记录保留原账号名和登录方式。自助注册会自动创建对应的人员记录（账号和人员一一对应），不赋予既有模块的默认角色权限。`/api/platform/auth/options` 只返回可选的政策链接。邮件投递和重置密码代码保留，暂不开放路由。
3. **显示应用列表**：门户请求 `/api/platform/apps`。`core` 每 5 秒扫描一次已安装模块的清单，这时只挑出这个人至少有一个菜单的模块，在内部网络里直接调用各模块的健康检查接口，然后把应用列表连同各模块是否健康一起返回。
4. **点开 notes（`/apps/notes/`）**：这条路由挂了登录校验。Traefik 先把请求头（包括 Cookie）发给 `core` 的 `/api/platform/auth/verify`，`core` 检查：是否已登录、这个模块是否存在、这个人有没有这个模块的菜单；如果访问的是某个菜单的页面（例如 `/apps/notes/settings/`），还要有那个菜单。
    - 都通过：返回"放行"，并附上一个 5 分钟有效、只能用于 notes 模块的令牌（JWT），令牌里写着这个人在本模块有哪些菜单和功能权限。Traefik 把令牌放进请求头，再转给 `notes-frontend`。
    - 没有登录：跳回登录页。没有菜单：返回"没有权限"。
5. **模块调用自己的后端（`/api/notes/items`）**：请求同样先经过第 4 步的校验，再到达 `notes-backend`。后端用 `core` 公开的公钥（`/api/platform/.well-known/jwks.json`）确认令牌是真的，从令牌里读出用户和菜单，然后返回这个人的记事。

这样设计的好处是登录逻辑只写在 `core` 一处。每个模块都不用自己实现登录，只需要验证令牌。

## 访客首页与联系人

访客首页读取 `GET /api/platform/apps`，列表和图标只返回允许公开访问的应用。管理员在「设置 → 应用管理」按版本配置应用网页入口的访问范围：公开、登录可访问、按现有授权访问。前两种范围只额外放行模块前端路径的 GET/HEAD；模块 API 仍走原有网关登录检查和模块权限。应用升级后重新确认访问范围。发布前应确认该模块的前端容器只提供可公开的网页和资源。

联系人是登录账号的私有通讯录，只能看到自己添加的账号。添加时按账号或邮箱精确匹配平台里已有的账号，邮箱只作为查找条件，不代表验证了邮箱归属；添加自己、不存在的账号或已停用的账号都会被拒绝。移除联系人只影响自己的列表，不影响对方的联系人列表，也不授予应用权限。

## `docker compose up -d --build` 做了什么

这条命令只管平台本体，不碰模块：

1. **读取配置**：读取 `docker-compose.yml` 和 `.env`，把 `${POSTGRES_PASSWORD}` 这类变量替换成 `.env` 里的值。
2. **下载现成镜像**：从 Docker Hub 下载 `traefik`、`docker-socket-proxy`、`postgres`。
3. **构建自己的镜像**（`--build` 的作用）：按各自的 Dockerfile 编译 `core`、`portal`、`installer`。Go 和 Node 只在构建时用到，最终镜像里只保留编译结果，所以宿主机上不需要安装 Go 和 Node。
4. **创建网络和卷**：第一次运行时会创建 `platform`、`socket`、`installer-socket` 三个内部网络，以及 `pgdata`、`core-data`、`modules-data` 三个卷。
5. **按顺序启动**：`core` 配置了"等 `postgres` 健康后再启动"，所以数据库先起来。`core` 启动时会建表；如果数据库里还没有任何用户，就按 `.env` 创建管理员账号。
6. **网关自动发现路由**：每个服务都带着 `traefik.*` 标签，例如 core 的标签表示"网址以 /api/platform/ 开头的请求转给我"。Traefik 通过 `socket-proxy` 读到这些标签后，自动生成转发规则，不需要单独写网关的配置文件。模块容器的标签由安装器生成，所以模块一启动，网关就认出它了。

`-d` 表示在后台运行，关掉终端后容器也不会停。每个服务都配置了 `restart: unless-stopped`，所以 Docker 重启后它们会自动起来，除非你手动执行过 `down`。模块容器也一样。

## 安装一个模块的过程

不管是在门户“应用管理”页上传，在构建器里点“安装”，还是在命令行运行 `npm run install:local` 或 `scripts/module install <模块包.zip>`，最后都由安装器完成，步骤相同。安装接口 `POST /api/platform/installer/modules` 的表单里二选一：`package` 是上传的模块包；`url` 是模块包的下载地址，由安装器自己去下载。构建器用 `url` 把服务器上构建好的软件包在内部网络里直接交给安装器，不经过浏览器。模块包最大 2 GB，网关和安装器读请求的超时放宽到 2 小时，带宽小的时候也能传完。

1. **打开模块包**：zip 里只能有 `module.yaml`、`compose.yaml`、`images.tar` 和图标。安装器校验清单（规范版本 `platform`、id、版本、服务、菜单、依赖），按白名单检查 `compose.yaml`（不允许端口映射、特权、宿主机网络、挂载宿主机目录、自己写标签等），并确认 `images.tar` 里的镜像正好是 `vb-<id>-<服务>:<版本>`，不能借机覆盖别的镜像。`requires` 里的模块必须已经装好，写了版本（如 `contacts>=0.2`）时版本也要满足；`optional` 里的模块可以没装，装了就要满足版本；反过来，已经被依赖的模块（可选依赖也算）不能装回不满足依赖的旧版本。清单里有 `privileges` 时，要管理员在页面上确认（命令行加 `--allow-privileges`）才继续。
2. **生成最终的 compose 文件**：在模块的 `compose.yaml` 上补上网络 `platform`、Traefik 路由标签（`/apps/<id>/` 和 `/api/<id>/`，排除 `/api/<id>/ext/`）和 `JWKS_URL`。访问省略末尾斜杠的 `/apps/<id>` 时会落到门户的 `portal/nginx.conf`，由门户统一 301 重定向到 `/apps/<id>/`（保留查询参数），再由网关匹配对应模块路由与登录校验。有 `docker-build` 特权的模块，后端再接上网络 `platform-build`，`DOCKER_HOST` 指向构建代理。有 `public-share` 特权的模块，再给 `/apps/<id>/s/` 和 `/api/<id>/s/` 各加一条不挂登录校验、优先级更高的路由，没有账号的人也能打开这两个前缀下的分享页。路由由安装器按约定生成，模块自己写不了，也就抢不走门户或别的模块的网址。
3. **导入镜像并启动**：`docker load`，然后以项目 `mod-<id>` 执行 `docker compose up -d`。网关通过标签自动接上路由，平台本体和其他模块不动。
4. **等健康检查**：最多 60 秒，后端 `/api/<id>/health` 要返回 2xx，前端端口要能连上。
5. **登记**：把清单和图标写进 `modules-data` 卷的 `<id>/` 目录。`core` 下一次扫描（最多 5 秒）就会认出它，门户里出现新卡片。
6. **失败时**：新装的模块删除容器；升级则恢复旧版本。安装日志会显示在页面上或命令行里。

卸载时先从 `modules-data` 卷里移走目录（门户里马上消失），再删除容器和镜像。数据卷默认保留，重新安装同一个模块后数据还在。被别的模块 `requires` 的模块不能先卸载；只被 `optional` 的模块可以卸载，依赖它的模块自己处理它不在的情况。

升级就是安装同一个 id 的新版本包，期间这个模块会中断几秒到十几秒，其他模块不受影响。

安装开始后，关掉页面或断网不会中断安装，结果可以稍后在“应用管理”页查看。

“应用管理”页一次可以选多个模块包，门户按列表顺序一个一个上传、安装（安装器本来就一次只装一个），每个包显示自己的状态、结果和日志。需要确认特权的包先跳过、等管理员确认后再排队，失败的可以重试。队列在浏览器里：关掉页面时，已经开始安装的那个会装完，排在后面的不会再装。有依赖的模块要把被依赖的排在前面。

> 已知限制：安装器只检查 `images.tar` 里 `manifest.json` 列出的镜像名。新版 Docker 导入时也可能读取 `index.json` 里的镜像名，理论上一个特意构造的包能借此覆盖别的镜像。因为只有有“应用管理”权限的人能上传，模块包也是自己打的，目前没有处理；以后要安装别人做的模块包时需要补上这项检查。

## 备案号

`.env` 的 `ICP_BEIAN`（ICP 备案号）和 `POLICE_BEIAN`（公安备案号）交给 `core`，`GET /api/platform/site` 不用登录就能取到。门户在登录页、首页和自带应用的底部显示它们（`portal/src/components/Beian.tsx`），分别链接到工信部和公安的备案查询网站；模块的内嵌页占满顶栏下面的区域，不显示。都留空时什么也不显示。

## 活跃度统计

平台自带的“统计”应用只给管理员，看谁在用平台、用哪些应用、用了多久。可通过 `.env` 的 `ENABLE_STATS` 控制是否启用整个统计能力（默认 `true`）；设为 `false` 后，`core` 不挂载 `/api/platform/stats*` 路由、不启动定时清理任务，`/api/platform/me` 返回 `statsAvailable: false`，门户隐藏“统计”入口且不发送心跳。在启用统计能力时，记录开关本身仍默认关闭，由管理员在“统计”应用里打开或关闭，也可以清空全部数据。数据只存在本平台的数据库里，不发给任何外部服务。

- **心跳**：启用统计能力时，门户在页面可见、最近 5 分钟有人操作（点击、按键、滚动，同源的模块内嵌页里的操作也算）时，每分钟向 `POST /api/platform/stats/beat` 报一次当前标签：`portal` 是首页，`portal:<id>` 是自带应用，其他是模块 id（`portal/src/activity.ts`）。切到一个标签时报一次“打开”。用户由会话 Cookie 识别。统计关着时 `core` 不记，门户照常发，不用知道开关。只在新窗口里直接打开的模块页面不经过门户，不计入。
- **登录**：统计开着时，登录接口记录每次成功和失败；用户名不存在的失败不记输入的用户名。
- **存储**（`core/stats.go`）：`activity` 每人每个应用每分钟一行，同一分钟的心跳只算一分钟，另记粗分的设备类型（手机、平板、电脑，不存完整的 User-Agent）；`activity_daily` 是按天的汇总；`login_events` 是登录记录。明细和登录记录保留 90 天，按天的汇总一直保留。日期按 `.env` 的 `STATS_TIMEZONE`（默认 `Asia/Shanghai`）算。
- **查看**：`GET /api/platform/stats?days=7|30|90`、`PUT /api/platform/stats/settings`、`DELETE /api/platform/stats` 都只给管理员。统计开着时 `/api/platform/me` 的 `stats` 为真，门户在头像菜单里提示每个人“正在记录使用时间”。管理员打开统计后，其他人的提示在他们下次打开或刷新门户时出现，记录从打开那一刻就开始。

## 门户主题

主题换门户的颜色、背景、组件样式、玻璃效果和首页，规范见 [docs/theme-spec.md](docs/theme-spec.md)。主题只有前端文件，没有容器：

- 在“主题”应用里上传（要“应用管理”权限）（或命令行 `installer install-theme <zip>`），安装器校验后解压到 `modules-data` 卷的 `.themes/<id>/`。目录以 `.` 开头，`core` 扫描模块时跳过它。主题带脚本时要管理员确认（命令行加 `--allow-script`），因为脚本在门户里以使用者的身份运行。
- `core` 的 `GET /api/platform/themes` 给登录用户列出全部主题，给游客只返回平台默认主题；`GET /api/platform/themes/<id>/<文件>` 只发清单声明的文件和 `assets/` 下的文件，游客只能读取默认主题的文件。
- `core` 的 `GET /api/platform/themes/<id>/export` 把已安装的主题打回主题包（zip）下载，要“应用管理”权限：包里是 `theme.yaml`、它声明的文件和 `assets/` 下的合法文件，能直接再上传安装。“主题”应用里每个主题的“导出”按钮用它。
- 平台默认皮肤和默认壁纸存在数据库 `settings` 表（`default_skin`、`default_wallpaper`），`GET /api/platform/appearance` 允许游客读取，`PUT` 仍要“应用管理”权限。每个人自己选的皮肤和壁纸存在自己的浏览器里；登录后优先使用个人选择，未登录时始终使用平台默认值，避免继承这台设备上一个账号的外观。
- 壁纸（`core/wallpapers.go`）存在 `core-data` 卷的 `wallpapers/` 下，每张一份大图（最宽 2560px）和一份缩略图（宽 480px），都是 JPEG。管理员上传的图片在上传时解码、按拍摄方向转正、缩小后重新编码，不原样保存。必应每日壁纸在有人请求它时才去取：存着的超过 6 小时就向 `cn.bing.com` 要今天的图，取不到时继续用存着的、一刻钟后再试，所以 `core` 要能连外网（它在 `platform` 网络上，能连）。游客只能读取当前平台默认壁纸，其他壁纸仍需登录；选了壁纸时，所有皮肤和主题都用它当页面背景。
- 门户把自己的 React 和一部分 Ant Design 组件放在 `window.vibebooth` 上，加载选用的主题脚本，主题调用 `registerTheme` 注册颜色参数、背景、玻璃效果和首页组件（`portal/src/themeHost.tsx`）。内置皮肤“经典”和“彩色方块”不是主题包，在门户代码里。
- 模块的页面在 iframe 里，不受主题影响。

## 模块之间怎么通信

以 notes 在记事里显示联系人姓名为例（notes 的 `module.yaml` 里写了 `requires: [contacts]`）：

1. 浏览器请求 `/api/notes/items`，和其他模块请求一样先经过网关的登录校验，再到达 `notes-backend`。
2. `notes-backend` 从自己的数据库里读出记事，里面只存了联系人 id；再在内部网络里直接请求 `http://contacts-backend:8000/api/contacts/ext/v1/contacts`，拿到联系人名单。
3. 两边按联系人 id 合并后返回给浏览器。

几条规则：

- **对内接口**（`/api/<id>/...`）只给模块自己的前端用；**对外接口**（`/api/<id>/ext/v1/...`）给其他模块的后端用，契约写在模块仓库的 `contracts/openapi.yaml`，不兼容的改动只能新开 v2。
- 数据只存在拥有它的模块里，其他模块只保存 id，不复制对方的表，避免改名、删除时两边对不上。
- 网关不转发对外接口：每个模块的路由规则都排除了 `/api/<id>/ext/`，浏览器访问会得到 404。
- 被调用的模块不可用时，调用方应该降级显示，而不是整页报错。

**平台的对外接口**：平台不再对外公开全量人员名单。模块只保存账号 id（即令牌里的 `sub`），通过 `http://core:8080/api/platform/ext/v1/users/{id}/contacts` 读取当前用户的联系人（传 `?mutual=1` 只返回互为好友），或通过 `GET /api/platform/ext/v1/users?ids=...&viewer=<sub >` 批量解析已知账号的头像与称呼，契约见 [contracts/openapi.yaml](contracts/openapi.yaml)。网关不转发 `/api/platform/ext/`。每个人在“联系人”里给别人写的备注只对自己生效，模块用对外接口的 `viewer` 参数和 `displayName` 字段把备注当称呼显示。

**目前的限制**：设计里模块之间要带“服务令牌”调用，网关拒绝越权调用；这一层还没实现。现在内部网络里的任何容器都能调用对外接口，所以对外接口只返回其他模块确实需要的字段（例如不返回备注）。以后实现服务令牌时，调用方改为经网关、带令牌调用。

## 人员、账号与权限

人员是家庭成员等“人”，账号是登录用的用户名和密码，都由 `core` 管。账号和人员一一对应：每个账号都有自己的人员（表 `users` 的 `person_id`），不再有单独的人员实体和“关联”操作，新建账号时自动创建对应的人员，自助注册也一样。显示名称优先级是 备注 > 姓名 > 账号：姓名存在人员（`persons.name`）里，没有姓名时用账号，别人给自己写的备注只在联系人里替代姓名显示。联系人采用双向好友机制：A 添加 B 后，A 侧显示“待对方确认”，B 在“联系人”中可以看到好友请求并同意或拒绝，同意后双方互为好友；任意一方移除联系人会同时解除双方的好友关系。管理员在门户的“联系人”应用里可以在“我的联系人”与“账号管理”之间切换；普通用户只看自己的联系人列表。所有人（包括管理员）都通过列表里的“我”入口改自己的姓名和头像，“账号”页签改密码：要先输入当前密码，新密码输入两次，改完后其他设备要重新登录，当前设备不用。“联系人”是门户自带的应用，出现在应用页、在标签页里打开，和模块的交互一样，代码在门户里。模块里的业务数据归模块自己。

权限分两种，都由模块在 `module.yaml` 里声明，平台按人分配，模块自己校验。平台只存“谁有哪个 id”，不理解它代表什么；不需要分权的模块什么都不写。

- **菜单**：模块的页面，网关按网址拦截。不写 `menus` 时平台补一个所有人可见的首页菜单。
- **功能权限**：模块里“能做什么”，例如记分、清零。不对应网址，网关不拦，由模块后端检查，前端据此决定按钮显不显示。“只读”不需要单独的权限：能打开页面、但没有操作权限的人就是只读。

```yaml
menus:
  - {id: home, name: 记事, path: /apps/notes/, default: [user]}
  - {id: settings, name: 设置, path: /apps/notes/settings/, requires: settings}
permissions:
  - {id: edit, name: 编辑, description: 新建和修改记事, default: [user]}
  - {id: settings, name: 设置, description: 清空全部记事, default: [admin]}
```

菜单写了 `requires` 时，这个页面跟着那项功能权限开关，“联系人”应用里不再单独列出这个菜单。

- **能不能用整个应用**：管理员在“联系人”应用的“权限”页签里给每个账号按应用开关（表 `app_grants`）。应用开关只管有没有这个应用：关掉的应用对他隐藏，网关也不放行，菜单和功能权限都不生效；开着时门户里就有入口，里面能看哪些页面按菜单算，一个页面都没有也照样有入口。没单独设置时，平台默认能用，模块按菜单默认值至少有一个菜单就能用。平台也算一个应用：关掉后他打不开门户（门户只显示“没有权限”，门户接口拒绝他），只能直接打开自己能用的应用，例如 `/apps/family-score/`。
- **谁有哪项权限**：管理员在“联系人”应用里对每个账号勾选或取消，覆盖默认值；没改过的跟随默认值。只记录和默认不同的部分（菜单在表 `menu_grants`，功能权限在表 `perm_grants`），模块升级新增的菜单和权限自动按默认值生效。管理员自动拥有常规权限。清单中声明 `opt_in: true` 的功能权限默认关闭，管理员也需要为账号单独开通；公开访问不会改变这项规则。
- **平台自己的权限**：平台也按同样的格式声明权限，模块 id 用保留名 `platform`，在“联系人”应用里排在第一组。目前有“设置”（打开“设置”应用，默认所有账号）和“应用管理”（安装、升级、卸载应用，默认管理员）。安装器的接口和“重新扫描模块”都按“应用管理”权限放行。“应用管理”权限也很大：有它的人能安装带特权的模块，只给信任的人。“联系人”应用的管理功能不开放：能管账号的人可以给自己勾上任何权限，等于管理员，所以仍然只给管理员。
- **看得到**：门户里有没有某个应用的入口只看应用开关；只有后端的模块没有入口。应用开着、但一个菜单都没有的人点进去，看到“暂无可访问的页面”的提示。
- **页面拦截**：网关校验时，`core` 按网址找到路径最长匹配的菜单，没有就返回一个说明原因的提示页（应用没开通、里面没有能看的页面、或者只是没有这一页），在门户的标签页里和单独打开时都能看，单独打开时带一个返回首页的按钮。接口不按菜单逐个拦，由模块后端按令牌判断；但应用关着或一个菜单都没有时返回 JSON 的“没有权限”，因为有的模块（例如构建器）只靠这一条挡住没有页面的人。模块首页（`path` 等于 `/apps/<id>/` 的菜单）下还放着静态资源，所以只要有这个模块的任一菜单就能打开；需要单独控制的页面要放在子路径下。
- **接口权限**：令牌里带着这个人在本模块的菜单 id（`menus`）和功能权限 id（`perms`），模块后端用 SDK 的 `Has("settings")` 判断功能权限，没有声明功能权限的旧模块用 `HasMenu`。例如 notes 的“清空全部记事”只允许有“设置”权限的人调用。接口要不要检查、检查哪一项，由模块自己负责。
- **图标**：`GET /api/platform/apps/<id>/icon` 发模块的图标。`core` 加载模块时还把 `icon.svg` 拆成底色和单色的图形（`core/icons.go`），应用列表里多给 `glyph`（图形的网址 `/api/platform/apps/<id>/glyph`）和 `color`（底色），门户的主题据此给图标换颜色；拆不开的图标没有这两项。
- **模块前端的导航**：模块前端可以调用 `GET /api/platform/apps/<id>/menus` 拿到当前用户的菜单来渲染导航，不用写死。
- **生效时间**：页面拦截立刻生效；模块令牌 5 分钟有效，而网关每个请求都会重新签发令牌，所以接口权限也是下一个请求就生效。

## 设置入口

模块的设置放在模块自己里面：模块在自己的页面上放设置入口（例如顶栏右侧的“设置”），只对有设置权限的人显示，设置的内容和数据都由模块自己负责；真正的权限由网关的页面拦截和模块后端的 `Has` / `HasMenu` 检查。门户自带的“设置”应用暂为空页；安装与构建集中在独立“应用管理”应用，按平台“应用管理”权限显示。旧清单里菜单上的 `settings: true` 仍然能装，平台不再使用。


## 平台内置构建服务

`builder/` 复用原构建器模块的源码检查、构建队列、日志、打包、缓存和保留规则，作为 Compose 自带服务运行。管理员在首页「应用管理 → 应用构建」上传源码 ZIP，构建成功后安装。现成安装包仍由原安装器处理。

浏览器接口位于 `/api/platform/builder/`。网关校验会话和管理员角色，签发 audience 为 `platform-builder` 的独立令牌；构建服务再次验证签名和管理员角色。普通应用管理授权不能获得构建权限。一次性内部下载地址只用于将构建包交给安装器。

数据保存在独立的 `builder-data` 卷。默认每应用保留 5 个成功和 5 个失败记录、最长 30 天、构建缓存上限 5 GB。构建参数默认继承部署配置的 GOPROXY 和 NPM_REGISTRY，可在构建器设置中覆盖。构建仍通过 build-proxy 操作模块镜像。原构建器模块和数据卷不自动卸载或迁移。

访客应用列表返回 loginRequired 标记。当前公开范围只覆盖前端文件，有后端接口的应用在创建标签和 iframe 前先询问登录。平台内确认登录后回到门户；直接访问应用地址则保留原应用地址作为登录返回路径。

未登录访问门户根路径时直接显示当前实例的公开应用，并使用平台默认外观。游客可直接打开免登录的应用；需要账号的应用会在创建标签页前询问是否登录。独立登录页处理登录、注册及返回路径，登录后的首页是个人应用工作台。可另行部署品牌官网，并把体验链接指向平台实例的根路径。

## 联系人与用户管理

门户把「用户」和「联系人」合并为「联系人」应用，旧 `/admin/users` 地址兼容跳转到 `/contacts`。账号和人员一一对应：每个账号都有自己的人员，不再有单独的人员实体和“关联”操作。

- 非管理员看到的是自己的联系人列表：可以按账号或邮箱精确添加平台里已有的账号（邮箱只作为查找条件，不代表验证了邮箱归属），查看对方姓名和头像，编辑只有自己看得到的私人备注，移除联系人；列表里的“我”入口用来改自己的姓名、头像和密码。
- 管理员看到的是所有账号（每个账号都是一个人）：可以新建账号（自动创建对应人员）、重置密码、停用账号、设置权限；选中账号后的“资料”页签改姓名、备注和头像，“账号”页签管用户名、管理员、停用和重置密码，“权限”页签管应用和菜单权限。管理接口仍仅向管理员开放。

显示名称优先级是 备注 > 姓名 > 账号：别人写的备注只对自己显示，姓名存在人员里，没有姓名时用账号。联系人读取、备注和删除均按当前会话的 owner_id 过滤；旧成员列表与备注接口也只允许本人和已添加账号对应的人员。旧联系人中可解析到账号的人员或邮箱在 contacts_users_v2 中一次性迁移，保留原私人备注；不能解析的旧记录保留在数据库但不展示，不会在后续启动时重复导入。

## 账号资料与应用管理入口

联系人中的当前账号只显示一次，管理员账号详情合并为账号和权限，不再提供单独的资料编辑。姓名和头像只能通过本人 `/me/name`、`/me/photo` 修改；旧管理员人员编辑接口拒绝写入。账号状态接口只接收角色和停用状态，不接收身份资料；管理员备注使用独立的 `/users/{id}/remark` 接口，重置密码仍要求验证管理员当前密码。

独立「应用管理」位于 `/applications`，统一由平台「应用管理」权限（`modules`，默认仅管理员拥有，管理员可在联系人权限中按需授权给其他用户）控制，包含三个页签：「应用管理」（展示已安装应用列表，支持设置访问范围、打开方式与卸载）、「构建和安装」（统一上传区自动识别源码包/软件包并打标签，源码包支持勾选「构建后安装」与权限范围，同时上传两类包时按混合队列处理，提交或安装成功后自动移出待上传列表；下方「任务记录」统一按时间倒序展示所有构建与安装任务：源码包展示构建状态与安装状态（已安装/安装失败/未安装），失败记录保留源码包支持通过 `POST /api/platform/builder/builds/{id}/rebuild` 一键重新构建，构建成功后自动删除源码包；直接上传的软件包展示安装状态与安装日志）和「应用开发」（开发指引与 Skill 下载）。安装器、构建服务（`/api/platform/builder/`）与访问范围配置（`/api/platform/app-access`）统一校验 `modules` 权限；旧地址 `/applications/build`、`/applications/build/settings`、`/admin/modules`、`/apps/builder/` 均兼容指向对应页签。

上传、记录和设置页面位于 `portal/src/pages/builder/`，使用门户的 Ant Design 配置、样式和滚动容器。旧构建器首页和设置地址分别跳转到 `/applications/build` 和 `/applications/build/settings`。

公开访问的应用为当前版本提供按用户授权的默认值：应用开关与可单独授权的页面默认开启，已有个人覆盖仍优先。功能权限及 requires 绑定页面继续遵循原规则。默认值读取 app_access 动态计算，不批量写入授权记录；取消公开或应用升级后自动回到原清单默认值。用户权限页、导航菜单和认证令牌使用相同的默认规则。

## 站点品牌设置与消息通知

- **独立「设置」与「平台设置」应用及内置应用统一按应用授权**（`core/menus.go`、`core/users.go`、`portal/src/builtin.tsx`、`portal/src/pages/Settings.tsx`）：「设置」（`/settings`，个人习惯与消息通知偏好）与「平台设置」（`/platform-settings`，站点与数据备份，兼容 `/settings/backup`）作为两个独立内置应用；不再提供单独的「平台」权限开关（未停用的账号即可登录门户），所有内置应用（「应用管理」「联系人」「设置」「平台设置」「外观」及开启 `ENABLE_STATS` 时的「统计」）在用户权限页中与第三方应用平级，各自作为独立应用通过 `app_grants`（`builtin:<id>`）按人开关，同时兼容旧版 `perm_grants` 历史授权。默认开启范围：普通用户默认拥有「联系人」「设置」「外观」，管理员默认拥有全部内置应用。
- **可视化站点设置**（`core/site.go`、`portal/src/pages/Settings.tsx`）：管理员在「平台设置 → 站点」可实时修改产品名称、上传自定义 Logo 与公安备案图标（PNG/JPEG/WebP 缩放重编码为 PNG，SVG 校验去脚本并以 `Content-Security-Policy: sandbox` 输出，保存在 `core-data/site/`）、备案号、政策链接与是否开放自助注册。`GET /api/platform/site` 优先返回数据库保存的值，未设置时回落到 `.env`；修改后同步更新顶栏字标、登录页标题、浏览器标签标题和图标以及底部公安备案图标。
- **平台消息通知底座**（`core/notifications.go`、`portal/src/components/NotificationBell.tsx`、`portal/src/browserNotify.ts`）：
  - **站内通知、SSE 实时推送与浏览器系统通知**：`GET /api/platform/notifications/stream` 通过 Server-Sent Events 推送未读数与新通知（取消全局 30 秒写超时并带 `X-Accel-Buffering: no`）。门户顶栏铃铛实时显示未读角标与弹窗提醒，点击通知可按 `link` 直达对应平台页面或模块标签页。用户在「设置 → 消息通知」可开启当前浏览器的系统级桌面通知（基于原生 `Notification` API 与现有 SSE，支持「仅在后台时通知」/「始终通知」，需 HTTPS 或 `localhost`）。已读通知保留 30 天、未读保留 90 天自动清理。
  - **个人级按应用通知接收偏好**：用户在「设置 → 消息通知」可按应用开关是否接收通知（按用户权限列出「联系人」「应用管理」「平台设置」及已安装的第三方应用），保存在 `user_notification_prefs` 表（接口 `GET /api/platform/notification-prefs`、`PUT /api/platform/notification-prefs/{appId}`，默认开启）。关闭某应用后，`core` 在投递时跳过该用户的站内写入、SSE 推送及离线外部通道推送。
  - **外部离线推送通道**：用户在「设置 → 消息通知」可添加个人推送通道（Bark、企业微信、飞书、钉钉、通用 Webhook），管理员还可添加系统级管理员通道，支持一键测试。用户在线（存在活跃 SSE 连接）时仅走站内实时提醒；离线且消息标记为 `urgent` 时异步触发外部推送。
  - **模块统一推送接口**：`POST http://core:8080/api/platform/ext/v1/notifications`（仅内部网络可达，支持按 `userIds` 或 `role: "admin"` 投递与 `dedupKey` 5 分钟防重合并），供论坛、意见箱、私信等模块复用；平台内置的联系人好友请求/通过和构建器构建完成/失败已接入该接口。
- **开发规范 Skill 与构建诊断**：内置构建服务新增 `GET /api/platform/builder/skill` 与 `GET /api/platform/builder/theme-skill`，分别打包下载 `skills/vibebooth-app-dev/` 与 `skills/vibebooth-theme-dev/`（含 `SKILL.md`、模板参考与零依赖自检打包脚本）；BuildKit 进度解析新增 `VertexStatus`（实时展示镜像层下载、解压与导出进度）；失败构建详情返回结构化 `diagnosis`（识别 Go/npm/PyPI 镜像源、磁盘空间、OOM），前端提供「一键配置国内源」「清理构建缓存」（`POST /api/platform/builder/cache/prune`）及「复制给 AI 修复」按钮。安装器生成模块最终 compose 时自动附加日志轮转配置（`json-file`、`max-size: 10m`、`max-file: 3`）。
- **新手指引、「应用开发」与「外观」页签及无感刷新**：登录首页顶部按角色展示可收起的「快速开始」任务卡（管理员 4 步：改初始密码与资料、定制站点与推送、开发上架首个应用、为自己定制主题外观）。指引关闭状态与已完成步骤按用户保存在 Postgres `user_onboarding` 表中（`core/onboarding.go`，随 `/api/platform/me` 返回并经 `GET/PUT /api/platform/me/onboarding` 跨设备同步，自动迁移早期浏览器本地记录）；用户关闭后不再自动打开，后续可从头像菜单「新手引导」临时展开查看而不重置关闭状态。「应用管理」对管理员新增「应用开发」页签（`/applications/dev`），原「主题」应用更名为「外观」并拆分为「主题」「壁纸」「主题开发」（`/themes/dev`）三个页签。安装、升级或卸载模块后，前端自动触发 `POST /api/platform/registry/reload` 并广播 `vibebooth:apps-changed`，无感刷新首页应用列表及已打开的模块内嵌页签。
- **Web 数据备份与恢复**（`installer/backup.go`、`portal/src/pages/Settings.tsx`）：「设置」改为左侧纵向菜单，管理员可见「数据备份」（`/settings/backup`）。备份与恢复执行器运行在受控的 `installer` 服务中（挂载 `backups-data`、`core-data` 并使用 `postgresql17-client`），避免向 `core` 开放 Docker 权限。支持立即备份、下载本地 `.tar.gz`（含数据库快照、`core-data`、`modules-data` 与可选的 `mod-*` 应用数据卷）、按天/按周定时自动备份与保留份数清理、可选 WebDAV 异地同步，以及校验管理员密码后的本地记录/上传文件恢复（恢复前自动创建保底快照）。
- **平台版本号展示与一键更新**（`VERSION`、`installer/platform_update.go`、`portal/src/pages/Settings.tsx`）：在「平台设置」中提供「关于」页签（`/platform-settings/about`，兼容 `/settings/about`），通过 `installer` 暴露 `/api/platform/installer/platform/*`（由 `platform-settings` 权限控制）。构建时通过 `VERSION` 文件与 `APP_VERSION`/`APP_COMMIT` 注入版本号；支持自动识别部署模式（预构建镜像 / 源码构建）、检查 GitHub 最新版本与远端镜像 digest 变更，并在预构建镜像模式下先预拉取 5 个平台服务镜像，再通过一次性辅助容器（`installer self-update-worker`）按 `build-proxy → builder → core → portal → installer` 顺序克隆原容器配置并重建替换，单服务失败自动回滚，状态与日志持久化在 `backups-data` 卷中跨越容器重启。
- **页面拖拽安装/构建与仿 iOS 安装动效**（`portal/src/zipInspect.ts`、`portal/src/installContext.tsx`、`portal/src/components/GlobalDropInstall.tsx`、`portal/src/components/IosInstallOverlay.tsx`）：有「应用管理」权限的账号可直接将电脑文件夹中的 `.zip` 拖到门户页面上（不拦截页面内已有的局部上传框）。浏览器端按需读取 zip 中央目录即可识别构建成果物包（含 `module.yaml`、`compose.yaml`、`images.tar`）与源码包（无 `images.tar`，支持单层根目录），并提取 `module.yaml` 和图标预览：成果物包弹窗确认是否继续安装并可选权限范围；源码包弹窗确认是否构建，勾选「构建并安装」后展示权限范围，构建完成后自动衔接安装并保存安装日志。安装或构建并安装期间，门户首页（经典、彩色方块及自定义主题的 `AppIcon`）在应用图标上展示仿 iOS 的暗色遮罩与顺时针扇形进度动效，完成时圆洞向外扩散并轻弹揭示新应用；不在首页标签时在右下角展示迷你进度胶囊。
- **首页应用排序、隐藏文件夹与右键/长按菜单**（`core/home_prefs.go`、`portal/src/components/HomeAppMenu.tsx`、`portal/src/pages/Home.tsx`）：登录用户支持在首页直接拖拽应用卡片/方块排序（移动端支持长按后拖动或进入排序模式），并可通过右键（移动端长按）呼出上下文菜单隐藏应用或卸载模块（「卸载」仅对有「应用管理」权限的账号且非内置应用显示，卸载前检查依赖并可选是否删除数据）。隐藏的应用收纳进首页末尾仿 iOS 风格的「已隐藏」文件夹，可点击打开启动或取消隐藏。排序与隐藏列表按用户保存在 Postgres `user_home_prefs` 表中，经 `GET/PUT /api/platform/me/home-prefs` 跨设备同步，未登录游客不可使用。
- **平台存储自动治理**（`installer/docker.go`、`installer/storage.go`、`builder/store.go`、`builder/docker.go`、`docker-compose.yml`、`scripts/install.sh`）：安装器升级模块前记录旧 `compose.yaml` 的镜像列表，升级与卸载成功后一并清理已移除服务的旧镜像并执行 `docker image prune -f`；安装器后台每 24 小时自动清理悬空镜像，并自动检测移除已废弃的旧版独立构建器数据卷 `mod-builder_data`（其他已卸载应用的业务数据卷按用户选择保留不动）；`scripts/install.sh` 与 `install.ps1` 更新平台后同样自动清理悬空镜像；平台全部服务统一配置 `json-file` 日志轮转（`10m × 3`）。内置构建器新增软件包总空间上限 `maxStorageGB`（默认 `3 GB`，默认 `maxPackages: 2`、`cacheGB: 3`），并在定时清理中自动清除超过 7 天未使用的构建缓存（`until=168h`），保存设置时立即异步触发清理。



