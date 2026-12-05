## Finding
Derlenememe nedeni kod değil, eksik bağımlılıklar: proje `--recursive` olmadan klonlanmış. `.gitmodules`'da tanımlı 4 submodule (`ext/glfw`, `ext/eigen`, `ext/nanovg`, `ext/pybind11`) klasörlerinin **tamamen boş** olduğunu doğruladım (listelemeler "Empty" döndü; sadece submodule olmayan `ext/coro` ve `ext/glad` dolu). Bu yüzden `cmake -S . -B build` daha configure aşamasında `CMakeLists.txt:14–18`'deki kontrolde FATAL_ERROR veriyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive..."*. Her submodule ayrıca derleme için zorunlu: `ext/nanovg/src/nanovg.c` `nanogui-obj` hedefine derleniyor (CMakeLists.txt:313), `include/nanogui/common.h:28` `<Eigen/Core>` çekiyor, `glfw_objects` hedefi `nanogui` kütüphanesine gömülüyor (CMakeLists.txt:81, 371), pybind11 binding'leri `ext/pybind11/tools`'tan bulunuyor (CMakeLists.txt:444).

Kod değişikliği yapmadım; bu ortamda komut çalıştırma aracım olmadığı için build'i bizzat koşturamadım, tespit statik kanıtlara dayanıyor ve hata senaryosuyla birebir örtüşüyor.

## Goal
Kod değişikliği gerekmiyor; eksik submodule'ler çekilerek proje derlenebilir hâle gelir.

## Steps
1. Proje kökünde: `git submodule update --init --recursive` (ağ erişimi gerekir).
2. Doğrulama komutlarını yeniden koşturun: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`.
3. Yalnızca Python binding'lerinde hata çıkarsa: `-DNANOGUI_BUILD_PYTHON=OFF` ile saf C++ derleyin (Python bulunamadığında CMake zaten uyarıyla otomatik kapatıyor, CMakeLists.txt:447–450).

## Checks
- Configure çıktısında "dependency repositories missing" hatasının kaybolduğunu, `ext/glfw/src`, `ext/eigen`, `ext/nanovg/src`, `ext/pybind11/tools` klasörlerinin dolduğunu kontrol edin.
- Build sonunda `nanogui`, örnek uygulamalar ve (Python açıksa) `nanogui-python` hedeflerinin derlendiğini görün.

## Risks and open questions
- 32-bit Windows derlemesi desteklenmiyor (docs/compilation.rst:40); 64-bit generator kullanın (VS2015+).
- Modern Python (3.8+) ile eski pybind11/FindPythonLibsNew sürümü sorun çıkarabilir; o durumda `NANOGUI_BUILD_PYTHON=OFF` ile ilerleyin — ana C++ kütüphane etkilenmez.