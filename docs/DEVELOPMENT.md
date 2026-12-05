# Разработка на Windows x64

Требуются Rust с MSVC, Visual Studio C++ Build Tools, Windows SDK, WebView2 Runtime, Git и Node.js версии 22.12 или новее. [Требования Tauri 2](https://v2.tauri.app/start/prerequisites/).

Проект использует Tauri 2, React 19, Vite 7, Tailwind 4 и TypeScript 5.9. Версии зависимостей фиксируются lock-файлами. Команды запуска приведены в [README](../README.md).

Системный слой Tauri разрешает каталог через `app_local_data_dir()`. На Windows типичный путь — `%LOCALAPPDATA%\com.axisflow.desktop`. Фактический путь к журналу отображается в диагностике.
