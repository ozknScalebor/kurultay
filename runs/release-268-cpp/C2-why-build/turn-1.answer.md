## Finding

Derlemenin configure aşamasında düşmesinin en olası nedeni **eksik git submodule'leri**; bu kopyada doğrulandı:

- `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri **boş** (`.gitmodules` tanımlı ama checkout edilmemiş).
- `CMakeLists.txt:14-18` tam bu durumda `FATAL_ERROR` veriyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! … git submodule update --init --recursive"*. Gördüğünüz hata büyük olasılıkla budur.
- Aynı submodule'ler derleme için de zorunlu: `ext/nanovg/src/nanovg.c` doğrudan derleniyor (`CMakeLists.txt:313`), `src/screen.cpp:40` `<nanovg_gl.h>`, `src/example1.cpp:55` `<stb_image.h>` (nanovg'den), `include/nanogui/common.h:28` `<Eigen/Core>` (ext/eigen), `CMakeLists.txt:444-446` `find_package(PythonLibsNew)` (ext/pybind11/tools).

Configure'da ikinci dereceden ama gerçek riskler:

- `CMakeLists.txt:1` ve `resources/bin2c.cmake:1` → `cmake_minimum_required (VERSION 2.8.12)`. **CMake ≥ 4.0** bunu reddeder ("Compatibility with CMake < 3.5 has been removed").
- `CMakeLists.txt:444-446` → `find_package(PythonLibsNew)`, `ext/pybind11/tools/FindPythonLibsNew.cmake` dosyasını arar; güncel pybind11 bu dosyayı dağıtmıyor → "Could not find a package configuration file provided by PythonLibsNew". Ayrıca `Python_ADDITIONAL_VERSIONS 3.7 3.6 3.5 3.4` Python 3.8–3.13'ü kapsamıyor.

Configure'u geçilse bile derleme aşamasında beklenen ek sorunlar (Linux+GCC, güncel pybind11/Eigen ile):

- `CMakeLists.txt:126-131` `-std=c++14` zorluyor; pybind11 3.x C++17 ister.
- `include/nanogui/python.h:21-75` ve `python/glcanvas.cpp:11` `PYBIND11_OVERLOAD` kullanıyor (pybind11 3.0'da kaldırıldı); `python/main.cpp:84,92,135,142` `py::gil_scoped_release(true)` / `gil_scoped_acquire::inc_ref/dec_ref` (2.6+ ile kaldırıldı).
- `python/glutil.cpp:4` `<pybind11/numpy.h>` → NumPy başlıkları gerekir; CMake'te numpy include dizini yok.
- GCC 13+ ile eksik standart başlıklar patlar: `src/screen.cpp:127` (`memset`, `<cstring>` yok), `src/screen.cpp:464,694,710` ve `src/widget.cpp:155,166` (`std::find/remove`, `<algorithm>` yok), `src/colorwheel.cpp:90-91,272-273`, `src/combobox.cpp:70,75`, `src/progressbar.cpp:36-37`, `src/slider.cpp:40,56`, `src/vscrollpanel.cpp:55,57`, `src/layout.cpp:58,150,205`, `src/tabheader.cpp` (`std::min/max/find_if`, `<algorithm>` yok). `std::function` kullanan `button.h`, `checkbox.h`, `slider.h`, `textbox.h`, `screen.h` vb. `<functional>` include etmiyor.
- `include/nanogui/opengl.h:38-45`: NVIDIA GL başlıkları kuruluysa derleme başarısız olur; çözüm `-DNANOGUI_USE_GLAD=ON` (ext/glad repoda mevcut, submodule değil).
- Bağlama aşaması için `xorg-dev`, `libglu1-mesa-dev`, `python3-dev` gerekir (README.rst:181-203).

## Goal

Projenin Linux + GCC üzerinde, güncel CMake/pybind11/Python ile configure ve derleme aşamalarını hatasız geçmesi.

## Steps

1. **Submodule'leri getir** (ön koşul): `git submodule update --init --recursive`. `ext/eigen` mirror URL'i erişilemezse (bu kopyada "transport 'https' not allowed" oldu) Eigen'i sistemden kurup include yolunu yönlendir.
2. **CMake uyumluluğu**: `CMakeLists.txt:1` ve `resources/bin2c.cmake:1`'de `cmake_minimum_required`'ı 3.5+ yap.
3. **Python tespiti**: `CMakeLists.txt:444-446`'da `find_package(PythonLibsNew)` yerine pybind11'in kendi akışını veya CMake'in `FindPython` modülünü kullan; `Python_ADDITIONAL_VERSIONS`'a 3.8–3.13 ekle.
4. **pybind11 uyumu**: submodule'ü bilinen-iyi bir sürüme sabitle (örn. 2.13.x) **veya** kodu 3.x'e taşı: `PYBIND11_OVERLOAD` → `PYBIND11_OVERRIDE` (`include/nanogui/python.h`, `python/glcanvas.cpp`), `python/main.cpp:84,92,135,142`'deki kaldırılmış GIL API'lerini güncelle, `CMakeLists.txt:126-131`'de C++17'ye geç.
5. **Eksik başlıklar**: 4. maddedeki dosyalara `<algorithm>`, `<cstring>`, `<functional>` include'larını ekle.
6. **NumPy**: `python/glutil.cpp:4` için Python hedefine NumPy include dizini ekle.
7. **Dokümantasyon**: `docs/compilation.rst`'a "CMake < 4 gerekir" ve `-DNANOGUI_USE_GLAD=ON` notunu ekle.

## Checks

- `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`
- `python -c "import nanogui"` ve `./build/src/example1`.

## Risks and open questions

- **Bu ortamda derleme doğrulanamadı**: komut çalıştırma aracı yok ve submodule'ler eksik; adımlar statik incelemeye dayanıyor.
- pybind11 submodule'ünün hangi commit'te olduğu buradan okunamıyor; pybind11 3.x iddiaları upstream sürüm notlarına dayanıyor, checkout edilen koda bakılarak doğrulanmalı.
- `ext/eigen` mirror URL'i erişilemez durumda; Eigen'i sistemden sağlamak en güvenli yol.