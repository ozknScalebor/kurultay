## Finding

Sorunun kaynağı büyük olasılıkla **eksik git submodule'ları**; kodda bir hata yok.

- `CMakeLists.txt:14-18`, `ext/glfw/src` dizini yoksa yapılandırmayı `FATAL_ERROR` ile kesiyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! ... git submodule update --init --recursive"*.
- Bu kopyada `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` klasörleri **tamamen boş** (`.gitmodules` bunları dış repo olarak tanımlıyor: `wjakob/nanovg`, `wjakob/glfw`, `eigenteam/eigen-git-mirror`, `pybind/pybind11`). Sizin de "hepsi boş" demeniz bunu doğruluyor; bu yüzden hata derleme aşamasında değil, **CMake yapılandırma aşamasında** oluşuyor.
- İkinci, bağımsız engel: `CMakeLists.txt:1` → `cmake_minimum_required(VERSION 2.8.12)`. CMake ≥ 4.0 bu satırı "Compatibility with CMake < 3.5 has been removed" hatasıyla reddediyor. Mevcut `build/CMakeCache.txt` içinde `CMAKE_POLICY_VERSION_MINIMUM:UNINITIALIZED=3.5` bulunması, bu uyumsuzluğun daha önce `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` ile geçici olarak aşıldığını gösteriyor.
- Üçüncü engel: `build/CMakeCache.txt` farklı bir kaynak yoluna işaret ediyor (`/home/runner/work/_temp/run-work/nanogui/nanogui`). Repo'yu başka bir dizine kopyaladıysanız, submodule'ları doldurduktan sonra da "CMakeCache.txt directory is different" hatası alırsınız; `build/` silinmeli.
- Bu ortamda submodule'lar `https` taşıması kapalı olduğu için indirilemedi; dolayısıyla derlemeyi burada doğrulayamıyorum.

## Goal

Submodule'ları ve sistem bağımlılıklarını tamamlayıp, uygun bir CMake sürümüyle temiz bir `build/` dizininde `nanogui`, örnekler ve (isteğe bağlı) `nanogui-python` hedeflerinin başarıyla derlenmesini sağlamak.

## Steps

1. **Submodule'ları doldurun** (ağ erişimi olan makinede, repo kökünde):
   `git submodule update --init --recursive`
   Alternatif: `git clone --recursive <repo-url>`. Bu, `ext/glfw/src` (GLFW), `ext/nanovg/src/nanovg.c` (NanoVG, `CMakeLists.txt:313`), `ext/eigen` (`include/nanogui/common.h:28` → `<Eigen/Core>`) ve `ext/pybind11` (`CMakeLists.txt:461`) klasörlerini doldurur; aksi halde sırasıyla "Cannot find source file: ext/nanovg/src/nanovg.c", "Eigen/Core: No such file or directory" ve pybind11 başlık hataları çıkardı.
2. **Eski build önbelleğini temizleyin**: `rm -rf build` (veya yeni bir dizin: `cmake -S . -B build2 ...`). `build/CMakeCache.txt` eski kaynak yolunu gösterdiği için yeniden kullanılamaz.
3. **CMake sürümünü netleştirin**: CMake 3.x (örn. 3.28) kullanın. CMake 4.x kullanmak zorundaysanız `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` ekleyin; kalıcı çözüm ise `CMakeLists.txt:1`'deki minimum sürümü 3.5'e yükseltmek (tek satırlık, isteğe bağlı değişiklik).
4. **Linux sistem bağımlılıklarını kurun** (`README.rst:181-185`): `apt-get install cmake xorg-dev libglu1-mesa-dev`; `CMakeLists.txt:250` bağlantı için `GL Xxf86vm Xrandr Xinerama Xcursor Xi X11 pthread rt dl` kütüphanelerini kullanıyor. Python bağlantıları için ayrıca `python3-dev`.
5. **Yapılandırın ve derleyin**:
   `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`
   Python modülü takılırsa önce `-DNANOGUI_BUILD_PYTHON=OFF` ile C++ tarafını derleyin (`CMakeLists.txt:444-450`): `FindPythonLibsNew` modülü `ext/pybind11/tools` altından geliyor ve `Python_ADDITIONAL_VERSIONS 3.7 3.6 3.5 3.4` arıyor; Python 3.12/3.13'te bulunamazsa eklenti "not building the Python plugin" uyarısıyla kapanıyor.
6. **Eigen submodule'u alınamıyorsa** sistem Eigen'ini kullanın: `-DNANOGUI_EIGEN_INCLUDE_DIR=/usr/include/eigen3` (`CMakeLists.txt:225-228`).

## Checks

- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` komutunun hatasız tamamlanması.
- Hedeflerin var olduğu doğrulanmalı: `nanogui`, `example1..example4`, `example_icons`, `nanogui-python` (Python için ayrıca `build/python/nanogui*.so`).
- `CMakeLists.txt` değiştirilirse `resources/check-style.sh` çalıştırılmalı.
- Bu ortamda submodule'lar indirilemediği için yukarıdaki doğrulama sizin makinenizde yapılmalı.

## Risks and open questions

- Ağ erişimi yoksa submodule'lar indirilemez; bu durumda yalnızca sistem paketleriyle (Eigen, GLFW, NanoVG kuruluysa) ilerlemek gerekir, ancak `CMakeLists.txt:14-18` kontrolü `ext/glfw/src` dizinini beklediği için bu kontrolün gevşetilmesi gerekir (kod değişikliği gerektirir).
- Python sürümünüz 3.8+ ise satıcı pybind11 kopyası uyumsuz olabilir; bu durumda Python hedefini geçici olarak kapatıp C++ tarafını doğrulamak en hızlı yol.
- CMake 4.x ile kalıcı uyum için `cmake_minimum_required` değişikliğini isterseniz, bunu ayrı bir adım olarak uygulamak gerekir.