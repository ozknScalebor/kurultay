## Bulgu

Projeniz derlenmiyor çünkü **git submodule'leri boş** — sorun kaynak kodda değil, ortamda:

- `ext/glfw`, `ext/eigen`, `ext/nanovg`, `ext/pybind11` dizinlerinin dördü de içeriksiz (list_dir ile doğrulandı); `.gitmodules` bu 4 submodule'u tanımlıyor.
- `CMakeLists.txt:14-18` bunu yokluyor ve yapılandırmayı FATAL_ERROR ile bitiriyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive..."*
- Bu kontrolü geçse bile derleme submodule'siz olmaz: `ext/nanovg/src/nanovg.c` derleme listesinde (`CMakeLists.txt:313`), Eigen include yolu `ext/eigen` (`CMakeLists.txt:226,259`), Python bağlamaları `ext/pybind11/include` ve `tools` dizinini kullanıyor (`CMakeLists.txt:444,461`).

Bu kopyada ayrıca `ext/eigen` fetch'i başarısız ("fatal: transport 'https' not allowed") — kısıtlı ağda `git submodule update` de takılabilir. Komut çalıştırma imkânı bu oturumda olmadığından derlemeyi burada yeniden üretmedim; bulgu doğrudan dosya/dizin incelemesine dayanıyor.

## Çözüm

1. `git submodule update --init --recursive` çalıştırın (veya depoyu `--recursive` ile yeniden klonlayın). Doğrulama noktası: `ext/glfw/src` dolu olmalı.
2. Ağ kısıtlıysa 4 bağımlılığı elle indirip ilgili `ext/...` dizinlerine koyun (nanovg: wjakob/nanovg, glfw: wjakob/glfw, eigen: eigenteam mirror / Eigen 3.3.x arşivi, pybind11: pybind/pybind11).
3. CMake 4.x kullanıyorsanız dikkat: `cmake_minimum_required(VERSION 2.8.12)` (`CMakeLists.txt:1`) CMake 4'te reddedilir ve `CMakeLists.txt:446`'daki `find_package(PythonLibsNew)` CMake 4'te kaldırılan FindPythonLibs'e dayanır — 3.x ile deneyin.
4. pybind11 submodule'ü eski olduğundan Python 3.12+ ile derlenemeyebilir; gerekirse `-DNANOGUI_BUILD_PYTHON=OFF` ile atlayın (Python bulunamazsa CMake zaten kendisi kapatıyor, `CMakeLists.txt:447-450`).
5. Sonra: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`

Durum "no_change": kod tarafında düzeltilecek bir şey yok; kontrol ettiğim kanıtlar yukarıda. Yapılandırma hâlâ FATAL_ERROR dışında bir derleme hatası veriyorsa hata mesajını paylaşın, nedeni netleştiririm.