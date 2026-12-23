# elkjs 0.12.2 源码与许可

CodeR 的 Mermaid 图表间接使用 elkjs。此组件选择上游允许的 **EPL-2.0** 分支，不将其改为 CodeR 的 Apache-2.0 许可。

许可证原文随包提供于 `third-party/elkjs-LICENSE.md`，同时收录在 npm 声明汇总中。

对应 npm 发布版本：<https://registry.npmjs.org/elkjs/-/elkjs-0.12.2.tgz>

该 npm 版本元数据记录的上游源码提交：<https://github.com/kieler/elkjs/tree/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d>

源码归档：<https://github.com/kieler/elkjs/archive/4ef2a1def157aab8a5ba6ae0807f888c982f8f7d.tar.gz>

构建说明见该提交的 README、build.gradle 和构建工作流。布局算法的 Java 源码由上游 [Eclipse ELK](https://github.com/eclipse-elk/elk) 项目提供，构建脚本通过 elkRepo 引用。应保留两者的版权与许可声明。CodeR 没有自行修改 elkjs 的算法；前端正常打包会进行代码压缩和模块转换。后续如修改 elkjs 或升级版本，须同步提供修改后的相应源码和更新本文件。
