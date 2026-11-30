# 妇科学刷题

纯静态的分章节刷题应用：目录 / 刷题 / 统计 + 题库管理。无后端、无框架，进度存在浏览器 localStorage。

## 在线使用

打开 GitHub Pages 地址即可，手机浏览器也能直接用。

## 本地预览

不要用 `file://` 直接打开（浏览器会拦截读取 JSON 题库），在当前目录起一个静态服务器：

```powershell
python -m http.server 8000
```

然后访问 `http://localhost:8000/`。

## 结构

| 路径 | 说明 |
| --- | --- |
| `index.html` | 主页面：目录、章节、刷题、统计（hash 路由） |
| `style.css` | 共用样式 |
| `script.js` | 路由、题库加载、判题、记忆调度 |
| `admin.html` | 题库管理页 |
| `admin.js` | 搜索、筛选、排序、分页、导出、重置 |
| `data/index.json` | 题库清单 |
| `data/subject-s1.json` | 妇科学题库（15 章 / 147 题） |

## 说明

- 路由：`#/`、`#/subject/:sid`、`#/chapter/:sid/:cid`、`#/quiz/:sid`、`#/quiz/all`、`#/wrong`、`#/stats`
- 学习状态保存在 `localStorage` 的 `quiz_state_v1`，只在本机生效，不会上传。
- 题库更新后刷新页面即可，前端不会把题库内容写进 localStorage。

## 复习规则

- 答错：当天至少再复习 3 遍，且最后一遍答对才移出今日错题队列；中途再错会继续排队。
- 答对：按 stage 间隔（0/1/3/7/15/30 天）安排下次复习；连续答对 3 次标记已掌握。
- 错题本：`#/wrong` 查看全部错题、今日待复习与已掌握，可一键开练。
