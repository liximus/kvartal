# Kvartal — мобильная версия

Проект подготовлен для двух сценариев:

1. **Автономное Android-приложение (`.apk`)** — без ПК и без внешнего сервера.
   Внутри приложения через [Chaquopy](https://chaquo.com/chaquopy/) запускается локальный Python-сервер `data_core.mobile_server` (быстрый режим без нейросетей `torch`/`transformers`/`onnxruntime`/`scikit-learn`), а поверх открывается полноэкранный `WebView` без полосы браузера.
2. **PWA / тест по Wi-Fi с ПК** — без пересборки `.apk`.

---

## Быстрая проверка с телефона по Wi-Fi (PWA)

1. На ПК запустите сервер с доступом из локальной сети:
   ```bash
   python play.py --host 0.0.0.0 --no-browser
   ```
2. На телефоне (в той же Wi-Fi сети) откройте `http://<IP-вашего-ПК>:8767/debug_renderer/hq_slice.html?mobile=1`.
3. В меню браузера выберите **«Добавить на экран Домой»** / **«Установить приложение»** — «Kvartal» откроются в полноэкранном режиме (`display: fullscreen`) без адресной строки.

---

## Сборка автономного `.apk` (Android)

Требуется **Android Studio** (или Android SDK 34 + JDK 17) и интернет для первой загрузки зависимостей Chaquopy/Gradle.

1. Откройте папку `mobile/android` в **Android Studio**.
2. Дождитесь синхронизации Gradle. Задача `syncAppSources` автоматически скопирует в сборку:
   - `data_core/`
   - `vision/__init__.py`, `vision/trees_sat.py`
   - `debug_renderer/`
   Исходники не дублируются в git.
3. Выберите **Build → Build Bundle(s) / APK(s) → Build APK(s)**.
4. Готовый `.apk` появится в `mobile/android/app/build/outputs/apk/debug/app-debug.apk`.

### Что входит в Python на телефоне
Устанавливаются только лёгкие зависимости для быстрой сборки чанков (`build_chunk_fast`):
`requests`, `numpy`, `pillow`, `shapely`, `pyproj`, `opencv-python-headless`, `beautifulsoup4`, `lxml`, `socksio`.

Тяжёлый ML-стек (`torch`, `transformers`, `onnxruntime`, `scikit-learn`) вынесен в optional-зависимости `.[hq]` в [pyproject.toml](../../pyproject.toml) и загружается лениво только на ПК.

### Настройки на телефоне
- При первом запуске на сенсорном экране автоматически включается мобильный пресет (`quality: 1` — «Баланс», `ao: false`, `grade: false`, 1 воркер сборки, текстура земли `768×768`) и экранное управление.
- Переключить экранное управление вручную можно в **Настройки → Управление → Экранное управление**.
