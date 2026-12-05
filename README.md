# AxisFlow

Локальное рабочее пространство для CNC-программ на Windows x64. Текущий этап описан в [FEATURES.md](docs/FEATURES.md).

## Запуск

Из корня проекта в PowerShell:

```powershell
npm.cmd ci
npm.cmd run tauri -- dev
```

Для оптимизированного Windows exe выполните `npm.cmd run tauri -- build --no-bundle`. Подготовка зависимостей требует доступа к npm и crates.io. Условия сборки и расположение данных описаны в [DEVELOPMENT.md](docs/DEVELOPMENT.md).
