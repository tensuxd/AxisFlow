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

## Анализ траектории

`axisflow_cnc::interpret(source, options, cancelled)` возвращает статус, движения и первую диагностику. `Options` принимает профиль, начальную точку в миллиметрах и шесть необязательных смещений G54–G59. Координаты движений представлены в миллиметрах. Строки и столбцы исчисляются с единицы, столбцы считаются в байтах UTF-8. `Motion::sample(tolerance_mm, max_segments)` возвращает точки движения с учётом допуска и ограничения сегментов.

`analyze_cnc` принимает `{source, options}` и возвращает `{status, rapid, linear, arcs, endMm, diagnostic}`. `cancel_cnc_analysis` запрашивает остановку текущей задачи. Статусы `stopped` и `cancelled` оставляют ранее рассчитанные движения доступными как неполный результат.

Поле `options.profile` принимает `haas`, `fanuc` или `sinumerikIso`. `toolLengthsMm` сопоставляет номера H со смещениями в миллиметрах. `programmedCoordinates` запрашивает траекторию без компенсации длины. `auxiliaryMCodes` задаёт номера подтверждённых вспомогательных команд. Toolpath IR сохраняет активный номер H в `lengthRegister` каждого движения.

Параметр `automaticPreview` разрешает подставлять ноль для отсутствующих смещений. `assumptions.workSystems` и `assumptions.lengthRegisters` перечисляют случаи подстановки в результате ядра и в сводке IPC. Панель включает этот параметр по умолчанию. Библиотечное значение по умолчанию сохраняет строгий режим.

`quickBackplot` включает программную траекторию кончика и восстановление точки после пропущенного G53. `macroVariables` передаёт исходные значения для прямых ссылок `#n` в Advanced. `rapidSegments` и `cutSegments` содержат плоские массивы пар вершин XYZ. `drawingIncomplete` отмечает пропуски визуализации по бюджету или допуску. Статус `partial` означает, что ядро сохранило вычислимые участки и зафиксировало пропуск.
