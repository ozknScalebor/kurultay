## Bulunan Sorun ve Çözüm

**Sorun:** Proje derlenmiyor çünkü **git submodule'ler (bağımlılıklar) indirilmemiş**.

### Neden Derlenmiyor?

CMakeLists.txt dosyasında (satır 14-18) şu kontrol var:
```cmake
if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
  message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! "
    "You probably did not clone the project with --recursive. It is possible to recover "
    "by calling \"git submodule update --init --recursive\"")
endif()
```

Proje şu bağımlılıkları git submodule olarak kullanıyor:
- `ext/glfw` - Pencere ve input yönetimi
- `ext/nanovg` - 2D vektör renderlama
- `ext/eigen` - Matematik kütüphanesi (header-only)
- `ext/pybind11` - Python bindings

Bu dizinler şu anda **boş** (sadece dizin var, içerik yok).

### Çözüm

Terminal'de proje kök dizininde şu komutu çalıştırın:

```bash
git submodule update --init --recursive
```

Sonra derlemeyi tekrar deneyin:

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug
cmake --build build --config Debug -j 4
```

### Ek Notlar

- **Windows'ta**: Visual Studio 2015+ gereklidir, 64-bit build için `-G "Visual Studio 14 2015 Win64"` kullanın
- **Linux'ta**: `apt-get install cmake xorg-dev libglu1-mesa-dev` (ve Python bindings için `python3-dev`)
- **macOS'ta**: Xcode command line tools gereklidir
- Proje **C++11** minimum gerektirir (CMakeLists.txt'de C++14 tercih ediliyor)

Bu proje **bakım modunda** - yeni özellikler için `mitsuba-renderer/nanogui` fork'una bakılmalı.