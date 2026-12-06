## Finding

Proje sizde derlenmiyor çünkü **`ext/` altındaki dört git alt modülü (glfw, nanovg, eigen, pybind11) boş** — checkout edilmemişler. `.gitmodules:1-13` bunları tanımlıyor, ancak `list_dir` ile baktığımda `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinlerinin tamamı içi boş.

Kırılma iki aşamada olur:

1. **Configure anında:** `CMakeLists.txt:14-18` kasıtlı koruma içerir — `ext/glfw/src` yoksa `FATAL_ERROR` verir: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive..."*. Yani `cmake -S . -B build` zaten burada duruyor.
2. O kontrol aşılırsa bile derleme yine patlar: `CMakeLists.txt:81` → `add_subdirectory(ext/glfw)`, `CMakeLists.txt:313` → `ext/nanovg/src/nanovg.c` doğrudan derleniyor, `CMakeLists.txt:221-226, 259, 444, 461` → GLFW/NanoVG/Eigen/pybind11 include dizinleri; kaynaklarda `include/nanogui/opengl.h:34-35` (`GLFW/glfw3.h`, `nanovg.h`), `include/nanogui/common.h:28` (`Eigen/Core`), `include/nanogui/python.h:7-10` (`pybind11/*`) bu dizinlerden geliyor.

Bu kopyada alt modüllerin çekilememesinin sebebi ortam kısıtı (`transport 'https' not allowed`); sizin makinenizde sebep büyük olasılıkla depoyu `--recursive` olmadan klonlamış olmanız.

## Goal

Kodda değiştirilecek hiçbir şey yok; `ext/` altındaki dört alt modül dolduğunda configure + derleme temiz geçmeli.

## Steps

1. Depo kökünde: `git submodule update --init --recursive` (CMake FATAL_ERROR mesajının önerdiği komut). Sonrasında `ext/glfw/src`, `ext/nanovg/src`, `ext/eigen`, `ext/pybind11/include` dolu olmalı.
2. Linux bağımlılıkları: Debian/Ubuntu → `apt-get install cmake xorg-dev libglu1-mesa-dev python3-dev`; Fedora → `dnf install cmake mesa-libGLU-devel libXi-devel libXcursor-devel libXinerama-devel libXrandr-devel xorg-x11-server-devel python3-devel`.
3. Doğrulama: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`.

## Checks

- Configure çıktısında "The NanoGUI dependency repositories (GLFW, etc.) are missing!" satırının kaybolması.
- `nanogui` kütüphanesi, `example1`–`example4` ve `nanogui` Python modülünün üretilmesi.
- Bu oturumda derlemeyi çalıştırabilmem için `run_command` aracı yok; teşhis tamamen statik incelemeyle konuldu (boş `ext/` dizinleri + `CMakeLists.txt:14` koruması + `#include` zinciri) — kanıtlar kesin ve tutarlı.

## Risks and open questions

- `.gitmodules:7-9` içindeki Eigen URL'si arşivlenmiş `eigenteam/eigen-git-mirror.git` adresi; 404 dönerse `ext/eigen` satırını resmî Eigen deposuna (`https://gitlab.com/libeigen/eigen`) yönlendirmek gerekebilir.
- Alt modüller dolduktan sonra da hata alırsanız çıktıyı paylaşın; o durumda sebep büyük olasılıkla eksik sistem paketleri veya derleyici sürümüdür — depo kodu upstream durumuyla uyumlu görünüyor.