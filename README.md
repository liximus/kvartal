# Kvartal

Открытая 3D-песочница реальных городов на базе OpenStreetMap и данных рельефа. Вводишь любой город, адрес или координаты — участки догружаются на лету и собираются в живой трёхмерный квартал.

- **Свободное исследование** — прогулка, езда на машине, дрон/полёт, вид от первого и третьего лица.
- **Живой город** — трафик, пешеходы, светофоры, смена времени суток и погоды.
- **Общественный транспорт** — автобусы, трамваи, троллейбусы, электрички и метро с маршрутами и расписанием.
- **Мультиплеер** — совместные поездки и прогулки по P2P.
- **Кроссплатформенность** — Linux, Windows, macOS и Android.

## Скачать

Готовые сборки (`.AppImage`, Windows `.zip`, macOS `.dmg`, Android `.apk`) — на странице [Releases](https://github.com/liximus/kvartal/releases).

## Запуск из исходников

Требуется Python 3.11+.

```bash
python3 -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -e ".[desktop]"
./play.sh                        # Windows: двойной клик по play.pyw
```

Полезные опции:

```bash
python play.py --place "Казань"         # открыть по адресу или городу
python play.py --origin "55.79,49.12"   # открыть по координатам
python play.py --offline                # только локальный кэш
python play.py --browser                # открыть в браузере
```

- `.[desktop]` — запуск в отдельном окне приложения (`pywebview`). Без него откроется обычный браузер.
- `.[hq]` — опциональный ML/CV-пайплайн (`torch`, `transformers`, `onnxruntime`, `scikit-learn`): сегментация фасадов SegFormer и локальный классификатор типа/этажности зданий.
- **Linux**: `./install_desktop.sh` создаёт ярлык в меню приложений.
- **Android**: см. [mobile/README.md](mobile/README.md).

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
