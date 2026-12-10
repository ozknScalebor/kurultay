## Finding

Cevaplarınız (configure aşaması · Linux + CMake 4.x · submodule'lar boş) doğrultusunda, birbirini izleyen üç ayrı configure engeli var; ilki düzeltilmeden diğerleri görünmez:

1. **CMake 4.x, projenin minimum sürümünü reddediyor.** `CMakeLists.txt:1` → `cmake_minimum_required (VERSION 2.8.12)`. CMake 4.0, 3.5'ten eski uyumluluğu kaldırdığı için configure daha ilk satırda `Compatibility with CMake < 3.5 has been removed from CMake` hatasıyla durur. Aynı satır `resources/bin2c.cmake:1` içinde de var; bu betik derleme sırasında `cmake -P` ile çalıştırılıyor (`CMakeLists.txt:279-284`), yani orada da aynı hata çıkar. *Kanıt doğrudan okundu, kesinlik yüksek.*
2. **Bağımlılık submodule'ları boş.** `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri bu kopyada boş; `CMakeLists.txt:14-18` `ext/glfw/src` yoksa doğrudan `FATAL_ERROR` veriyor ("The NanoGUI dependency repositories (GLFW, etc.) are missing!"). İlk engel aşılsa bile configure burada durur. *Kesinlik yüksek.*
3. **Vendored GLFW de aynı eski minimum'a sahip olabilir.** `CMakeLists.txt:81` `add_subdirectory(ext/glfw)` çağırıyor; alt projenin kendi `cmake_minimum_required` satırı eski olduğunda configure bu kez alt projede durabilir. Ayrıca `CMakeLists.txt:444-446` Python tespiti için `ext/pybind11/tools/FindPythonLibsNew.cmake` dosyasına muhtaç — submodule boşken bu da ayrı bir hata kaynağı. *Submodule içerikleri okunamadığı için kesinlik orta; doğrulanması gerekiyor.*

İleriye dönük riskler: Linux'ta X11/GL geliştirme paketleri gerekiyor (`CMakeLists.txt:249-256`, `.travis.yml:25-31`); NVIDIA GL başlıkları kuruluysa `include/nanogui/opengl.h:38-45` derlemenin başarısız olabileceğini açıkça uyarıyor.

## Goal

CMake 4.x altında `cmake -S . -B build` configure'un sonuna kadar çalışması; submodule'lar klonlandıktan sonra derlemenin de ilerleyebilmesi. Kod davranışında değişiklik yok; yalnızca CMake uyumluluğu ve ortam/bağımlılık düzeltmesi.

## Steps

1. **Ortamı tamamlayın (kod değişikliği değil):** `git submodule update --init --recursive`. `CMakeLists.txt:14-18`'deki FATAL_ERROR'un tek gerçek çözümü budur; CMake tarafında bunu atlatacak bir değişiklik yapılmamalı. Bu oturumda ağ erişimi olmadığı için burada çalıştırılamıyor, sizin tarafınızda yapılmalı.
2. **`CMakeLists.txt:1`:** `cmake_minimum_required (VERSION 2.8.12)` → `VERSION 3.10`. 3.10, CMake 4.x şartını karşılar ve eski dağıtımları dışlamaz. `CMakeLists.txt:3-12`'deki `CMP0048`/`CMP0058` blokları bu değişiklikle fiilen gereksiz hale gelir ama zararsızdır; minimal değişiklik için oldukları gibi bırakılır.
3. **`resources/bin2c.cmake:1`:** aynı şekilde `VERSION 3.10`. Aksi halde configure geçse bile `nanogui_resources.cpp` üretilirken (`CMakeLists.txt:279-284`) derleme kırılır.
4. **Vendored bağımlılıkları yamamadan geçin:** configure'a `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` ekleyin; bu, `add_subdirectory(ext/glfw)` (`CMakeLists.txt:81`) içindeki alt proje `cmake_minimum_required` çağrılarını da kapsar, submodule dosyalarına dokunmadan çözüm verir. Aynı notu ve Linux önkoşullarını `docs/compilation.rst:9-22` komut bloğuna kısa bir açıklama olarak eklemek tekrarları önler.
5. **Linux önkoşulları / kapsam:** `.travis.yml:25-31`'deki paketlerin güncel karşılıkları (`libgl1-mesa-dev`, `libxxf86vm-dev`, `libxrandr-dev`, `libxinerama-dev`, `libxcursor-dev`, `libxi-dev`, `libx11-dev`) ve Python eklentisi isteniyorsa `python3-dev`. Python eklentisi gerekmiyorsa `-DNANOGUI_BUILD_PYTHON=OFF` ile `CMakeLists.txt:440-454` bloğu devre dışı bırakılabilir. NVIDIA başlıklarıyla derleme hatası görülürse `-DNANOGUI_USE_GLAD=ON` (`include/nanogui/opengl.h:38-45`).

## Checks

- `cmake --version` (4.x doğrulaması) ve `git submodule status` (dört submodule'un da dolu olduğunun kontrolü).
- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug -DCMAKE_POLICY_VERSION_MINIMUM=3.5` → configure hatasız bitmeli; `CMakeLists.txt:447-453` çıktısında Python eklentisinin durumu ("building the Python plugin." / "not building the Python plugin!") beklenen şekilde olmalı.
- `cmake --build build --config Debug -j 4` → `nanogui`, örnekler ve (açıksa) `nanogui-python` hedeflerinin derlenmesi; `bin2c` adımının `nanogui_resources.cpp/.h` ürettiğinin görülmesi.
- **Bu ortamda doğrulama yapılamadı:** submodule'lar boş, ağdan indirme yasak ve bu oturumda komut çalıştırma aracı bulunmuyor; yukarıdaki komutlar burada koşturulamadı, yalnızca kaynak kod üzerinden analiz edildi.

## Risks and open questions

- `ext/glfw` ve `ext/pybind11` içerikleri okunamadığı için 3. adımdaki ek engel ve eski pybind11'in Python 3.12/3.13 ile derlenebilirliği doğrulanamadı; Python tarafında hata çıkarsa geçici çözüm `-DNANOGUI_BUILD_PYTHON=OFF`.
- Minimum sürümün 3.10'a çıkarılması hâlâ CMake 2.8/3.0 kullanan ortamları etkiler; daha geniş uyumluluk istenirse 3.5 yeterli (CMake 4.x alt sınırı), ancak yeni CMake sürümlerinde deprecation uyarısı üretir.