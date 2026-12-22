# Kvartal

Локальная 3D-карта российских городов с автоматической сборкой участков и режимом прогулки, езды и городского транспорта.

## Установка

Требуется Python 3.11+.

```bash
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e ".[desktop]"
```

- `.[desktop]` — запуск в отдельном окне приложения (`pywebview`). Без него откроется обычный браузер.
- `.[hq]` — опциональный ML/CV-пайплайн (`torch`, `transformers`, `onnxruntime`, `scikit-learn`): сегментация фасадов SegFormer и локальный классификатор типа/этажности зданий.

## Запуск

```bash
./play.sh                               # Linux / macOS
python play.py --place "Казань"         # открыть по адресу или городу
python play.py --origin "55.79,49.12"   # открыть по координатам
python play.py --offline                # только локальный кэш
python play.py --browser                # открыть в браузере
```

- **Windows**: двойной клик по `play.pyw`.
- **Linux**: `./install_desktop.sh` создаёт ярлык в меню приложений.
- **Android / телефон**: см. [mobile/README.md](mobile/README.md).

## Управление

- `1`–`5` и стрелки — выбор режима в меню/паузе, `T` — время и погода, `Esc` — пауза.
- `F5` — смена камеры.
- `E` — вход в метро/электричку и выбор выхода.
- `R` — расписание и маршруты на остановке или в транспорте.

## Тесты

```bash
python -m unittest discover -s tests
node --test tests/*.test.mjs
```

## Источники данных

- Картография и маршруты: © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors (ODbL).
- Рельеф: AWS Elevation Tiles (Terrarium).
- Спутниковые снимки: Esri World Imagery.

## Лицензия

Код проекта распространяется под лицензией [GPLv3](LICENSE). Внешние библиотеки в `debug_renderer/vendor/` сохраняют свои лицензии.
