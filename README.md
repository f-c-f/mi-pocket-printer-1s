# 口袋冲印室 · 米家口袋照片打印机 1S

**[直接打开网页版](https://f-c-f.github.io/mi-pocket-printer-1s/)** · 建议使用 Windows 桌面版 Chrome 或 Edge。

在 Windows 电脑上选照片、调整构图，通过经典蓝牙打印到米家口袋照片打印机 1S。面向国行 1S，非小米官方软件。V6 在本机浏览器里处理照片，不需要启动 Python 或本地服务器。

[下载 Windows 版](https://github.com/f-c-f/mi-pocket-printer-1s/releases/latest/download/Mi1S-Windows-v6.zip) · [只下载离线网页](https://github.com/f-c-f/mi-pocket-printer-1s/releases/latest/download/Mi1S-Direct-v6.html) · [Python 工具包](https://github.com/f-c-f/mi-pocket-printer-1s/releases/latest/download/Mi1S-Python.zip) · [发布说明](https://github.com/f-c-f/mi-pocket-printer-1s/releases/latest)

![口袋冲印室的本地网页，左边是照片预览，右边是蓝牙连接和照片调整](docs/studio.png)

## 第一张照片

1. 在 Windows 的蓝牙设置里配对打印机。让设备开机并等待连接，暂时断开手机和其他打印工具。
2. 用新版桌面 Chrome 或 Edge 打开[口袋冲印室](https://f-c-f.github.io/mi-pocket-printer-1s/)。如果希望离线使用，可以下载 `Mi1S-Direct-v6.html` 在本机打开。
3. 点击「连接打印机」，选择自己的米家口袋打印机。网页版首次连接会自动读取蓝牙地址。核对尾号后，点「继续连接」，再次选择同一台打印机。看到电量和空闲状态后再继续。连接和状态查询不会出纸。
4. 拖入、粘贴或选择照片。横图会自动旋转。选「完整」保留全部内容，选「铺满」裁切到相纸比例，选「留边」加白框。重要内容尽量放在安全线内。
5. 默认打印 1 份。点击「打印 1 张」检查最终图像，点击「确认打印 1 张」才会提交。保持网页打开，等待出纸。

支持 JPG、PNG、WebP 输入。可以调亮度、饱和度、色温和 ZINK 增强，也可以只导出 PNG。打印会生成 1040 × 1560 像素、最大 500 KiB 的 JPEG。

## 同一张照片打印多份

在线版和离线版都可以用打印按钮左侧的 **− / +** 选择 1–10 份，每份用一张相纸。比如给三位朋友各印一张合照，选 3 份，点「打印 3 张」，核对预览和用纸量后，点一次「确认打印 3 张」即可。

网页逐张提交相同的照片，等上一张完成、设备空闲后再发下一张。点「停止后续」可以停掉尚未提交的份数，打印机已接收的那张会继续打印。换照片或本次打印结束后，份数恢复为 1。

如果缺纸、断线或任务结果异常，网页不会自动重印。先核对实际出纸，必要时用「任务查询」查看最近一张的状态，再决定是否补印。

## 自动读取蓝牙地址

网页版 V6.3 首次使用两个蓝牙通道。先通过配件服务读取打印机报告的地址，再通过打印通道查询状态。两次选择之间会短暂断开，无需重新配对。若第二次选错了设备，可以在弹窗中重试。验证成功后，打印和状态查询共用同一条连接。

默认勾选「在此浏览器记住地址」，只有收到有效的打印机状态才会保存。下次点击「连接打印机」可跳过读取步骤。换打印机时，先断开连接，再点设置图标，选择「重新读取地址」。不想保存时可以取消勾选，或在设置里清除记录。

此前下载的 V6.2 离线版仍然优先尝试免地址直连。如需自动读取配件地址，请打开[在线版](https://f-c-f.github.io/mi-pocket-printer-1s/)。

## 无法读取地址时

- 如果浏览器没有列出配件，或配件地址读取失败，点「尝试免地址直连」。网页先查打印机状态，超时或回复格式不符时再通过打印通道查询地址。只有读到有效地址才会短暂断开并用地址重连。若直连返回 `-8201`，可手动填写地址。
- 设置里的「仅尝试免地址直连」只查询一次状态，不使用或覆盖已有地址，也不会在失败后继续查询地址。
- 在线版可以点「查找并填写蓝牙地址」，按提示查到打印机完整的 12 位蓝牙地址后粘贴。设备名末尾的四位不够。也可以从连接按钮旁的设置图标进入。
- 如果希望从 Windows 配对记录自动识别地址，可以完整解压 Windows 版，双击 `自动识别.exe`。它查找唯一匹配的已配对设备，打开同目录的离线网页后退出。看到「Windows 已识别」后再点击「连接打印机」。此程序没有数字签名，[源码在这里](web/AutoConnect.cs)。
- 如果识别到多台打印机，工具会停止自动选择。浏览器仍需由你选中正确设备。自动识别依据蓝牙名称，不能确认具体硬件型号，请只选择 1S。
- 如果浏览器里没有相应的蓝牙串口，先确认已在 Windows 配对并关闭其他占用连接的程序。仍无法连接时，可试下方的 Python 工具。

网页会记录最近一次打印任务号。在线版和离线版的记录相互独立，首次使用网页版需重新授权。网站只提供静态页面，照片在浏览器内处理，通过本机蓝牙发送。Windows 辅助程序通过本地文件网址的片段传递地址，在线版不接受这种参数。请避免分享含设备地址的链接或截图。

## 换纸和校准

将同包橙色校准卡放在纸叠最下面，条码朝下，相纸光面朝上。换纸后正常打印第一张，打印机会先校准并退卡，再打印照片。网页只能在打印机报告状态时显示提示，无法预先检测纸仓。详见[小米 1S 常见问题](https://www.mi.com/tw/support/faq/details/KA-567196/)。

## Python 工具

仅在需要备用连接方式或排查问题时使用。Windows 需要支持经典蓝牙的 Python 3.10 或更新版本。解压 `Mi1S-Python.zip`，在解压目录中运行。使用源码时请先进入 `python` 目录。

| 用途 | 命令 |
| --- | --- |
| 只读检测蓝牙通信和电量（V2） | `python check.py` |
| 安装照片处理依赖 | `python -m pip install "Pillow>=10"` |
| 单张预览、确认打印（V3，需要 Tk） | `python print_photo.py` |
| 查询原任务，例如 68 | `python print_photo.py --job 68` |
| 打开本地网页版（V4） | `python __main__.py` |

V4 也可以直接运行 `python Mi1S-Python.zip`。它使用本机回环地址，打印期间需要保留终端窗口，结束后按 Ctrl+C 退出。V2 和 V3 的只读查询不需要 Pillow。

## 验证范围

国行 1S 实机已在只读检测页通过配件服务读到地址，也已在单独填写完整地址时读到打印机状态。早期 Python V3 已实际出纸。网页版 V6.3 从自动读取到出纸的完整流程仍待实机验证。

Chrome 和 Edge 的模拟串口测试覆盖自动读取、地址验证、取消和重试、地址记忆、免地址直连、校准提示、多份连打、中途停止和断线处理。地址连接模式下，单份和连续三份的发送数据与 Python 版逐字节一致。

## 构建与测试

使用 Node.js 22 或更高版本。在项目根目录运行以下命令。

```sh
npm ci
npm run build
```

输出为 `web/Mi1S-Direct-v6.html`。Windows 上可运行 `npm run build:windows` 同时生成配套辅助程序，它使用系统 .NET Framework 的 C# 编译器。再用 `python package_release.py` 生成 `dist` 下的下载文件和 SHA-256 校验值。

GitHub Pages 从 `main` 分支的 `/docs` 目录发布。修改网页源码后，运行 `npm run build:pages` 并一起提交生成的 `docs/index.html`。在 PowerShell 中设置 `$env:PRINTER_URL="https://f-c-f.github.io/mi-pocket-printer-1s/"` 可对线上版本运行同一套模拟测试。

[只读地址检测页](https://f-c-f.github.io/mi-pocket-printer-1s/lab/)单独构建。在已配对的 Windows 电脑上点「通过配件读取」，确认末四位后再点「用蓝牙验证地址」，两次选择同一台打印机。配件证书或签名无法验证时会停止。检测页不保存地址，不会自动填入打印首页。修改检测页后运行 `npm run build:lab` 和 `npm run test:lab`，提交生成的 `docs/lab/index.html`。

运行 `npm test` 使用本机 Chrome 和模拟串口。PowerShell 中可设置 `$env:BROWSER="msedge"` 换用 Edge。随后运行 `python tests/compare.py` 验证测试图及两端的发送数据，需要 Pillow。运行 `python tests/test_discovery.py` 检查设备名称匹配。以上测试不会连接真实打印机。

## 致谢与第三方许可

- 浏览器的蓝牙协议与传输模块改编自 [khromov/mi-photo-printer-studio-web](https://github.com/khromov/mi-photo-printer-studio-web/tree/7bae2b8ee6dca9fb1bc82fe4e41f0aa2de37ab9f)。调整了国行回复版本、设备信息解析与任务号校验。见 [MIT 许可与变更说明](web/NOTICE.txt)。
- Python 协议模块及国行兼容参考来自 [Reitangle/mi-photo-printer-docker](https://github.com/Reitangle/mi-photo-printer-docker/tree/41f205c3b1f75a6bda2cb95b91d1beaee6ae96af)。见 [MIT 许可](python/photoprinter1s/LICENSE)。
