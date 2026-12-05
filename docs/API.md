# Desktop API

| Команда | Запрос | Успешный ответ |
| --- | --- | --- |
| `load_settings` | Без параметров | `{version, compact, sidebar, editorFontSize, openEncoding}` |
| `save_settings` | `{settings: {version, compact, sidebar, editorFontSize, openEncoding}}` | `null` |
| `diagnostics` | Без параметров | `{version, os, arch, logPath}` |

Ошибка загрузки или записи возвращается строкой. При отсутствии файла загрузка возвращает настройки по умолчанию.

## Редактор

| Команда | Запрос | Успешный ответ |
| --- | --- | --- |
| `open_document` | `{id, encoding}`, где `null` включает автоопределение UTF-8/BOM | Документ или `null` при отмене |
| `save_document` | `{draft, saveAs}` | Сохранённый документ или `null` при отмене |
| `close_document` | `{id}` | `null` |
| `load_session` | Без параметров | Сессия или `null` |
| `save_session` | `{session}` | `null` |

Документ содержит `id`, `title`, нормализованный текст `text` с LF и `format` с исходной кодировкой и окончаниями строк. Черновик дополнительно содержит `dirty` и позицию курсора `cursor`. Сессия состоит из `activeId` и `drafts`.
