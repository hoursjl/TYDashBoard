# 桌面看板

一个面向 Windows 10/11 的 Electron 桌面看板 MVP。

## 直接运行 EXE

给使用者时，不需要安装 Node.js，也不需要打开命令行：

1. 在开发机双击 `build-exe.bat`。
2. 等待构建完成。
3. 打开项目下的 `release` 文件夹。
4. 双击 `DesktopBoard-0.2.0-x64.exe` 安装版，或者双击 `DesktopBoard-0.2.0-portable.exe` 便携版。

推荐先使用便携版测试功能；需要创建桌面快捷方式时使用安装版。

## 开发运行

```bat
npm.cmd install
npm.cmd run dev
```

## 只构建前端

```bat
npm.cmd run build
```

## 构建 Windows EXE

```bat
npm.cmd run dist
```

也可以直接双击：

```text
build-exe.bat
```

输出目录：

```text
release\
```

可用的打包命令：

- `npm.cmd run dist`：同时生成安装版和便携版。
- `npm.cmd run dist:portable`：只生成便携版 EXE。
- `npm.cmd run dist:installer`：只生成安装程序。

## 当前功能

- 深色半透明玻璃风格的记事栏和任务栏。
- 编辑模式 / 锁定模式。
- 工作区拖动、8px 对齐、折叠、透明度和模糊强度调节。
- 记事分条编辑、删除、清空确认。
- 每条记事支持闹钟提醒、提前提醒和稍后提醒。
- 任务开始、暂停、继续、完成和完成鼓励动画。
- 已完成任务归档、恢复到桌面、累计时间和完成次数统计。
- 归档数据 JSON / CSV 导出。

## 当前说明

当前桌面模式使用 Windows `WorkerW` 桌面层嵌入：每个工作区是一个独立的透明子窗口，只覆盖自身的卡片范围，不会遮罩整个桌面；后台管理和归档使用独立窗口。应用驻留系统托盘，工作区状态保存在本地。
