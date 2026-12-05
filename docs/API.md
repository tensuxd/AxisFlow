# Desktop API

| Команда | Запрос | Успешный ответ |
| --- | --- | --- |
| `load_settings` | Без параметров | `{version, compact, sidebar}` |
| `save_settings` | `{settings: {version, compact, sidebar}}` | `null` |
| `diagnostics` | Без параметров | `{version, os, arch, logPath}` |

Ошибка загрузки или записи возвращается строкой. При отсутствии файла загрузка возвращает настройки по умолчанию.
