## Finding

Derlenememe nedeni **kod değil, eksik git submodules**. Bu kopyada 4 alt modülün dizinleri var ama içerikleri tamamen boş (kontrol edildi):

| Alt modül | Durum | Kullanım noktası |
|---|---|---|
| `ext/glfw` | **boş** | `CMakeLists.txt:14` kontrolü, `:81` `add_subdirectory`, `include/nanogui/opengl.h:34` `<GLFW/glfw3.h>` |
| `ext/nanovg` | **boş** | `CMakeLists.txt:313` `ext/nanovg/src/nanovg.c` derleniyor, `include/nanogui/opengl.h:35` `<nanovg.h>` |
| `ext/eigen` | **boş** | `include/nanogui/common.h:28` `<Eigen/Core>` (tüm proje Eigen'e bağlı) |
| `ext/pybind11` | **boş** | `CMakeLists.txt:444,461`, `include/nanogui/python.h:16` `<pybind11/pybind11.h>` |

Sadece `ext/coro` ve `ext/glad` repoda doğrudan duruyor (submodule değil), onlar dolu. `.gitmodules` bu 4 alt modülü tanımlıyor.

CMake bilerek duruyor — `CMakeLists.txt:14-18`:
```cmake
if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
  message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ...")
endif()
```
`cmake -S . -B build` bu FATAL_ERROR ile başlangıçta düşer. Guard aşılsa bile `ext/nanovg/src/nanovg.c` (`:313`) ve GLFW kaynakları (`:366,371`) olmadan yapı yine kırılır.

## Goal

Projeyi derlenebilir hâle getirmek: 4 boş alt modülün checkout edilmesi; kod değişikliği gerekmiyor.

## Steps

Kullanıcının kendi makinesinde (ağ erişimi olan ortamda):

1. `git submodule update --init --recursive` — README'nin ve `CMakeLists.txt:17`'nin önerdiği komut, `.gitmodules`'daki 4 kaydı doldurur.
2. Kontrol: `ext/glfw/src`, `ext/nanovg/src/nanovg.c`, `ext/eigen/Eigen/Core`, `ext/pybind11/include/pybind11/pybind11.h` mevcut olmalı — `CMakeLists.txt:14` guard'ı artık geçer.
3. `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`.

## Checks

- Configure çıktısında "dependency repositories missing" FATAL_ERROR'ının kaybolması.
- `nanogui`, `nanogui-python`, `example1..4`/`example_icons` hedeflerinin derlenmesi.
- Bu ortamda doğrulanamadı: alt modüller burada getirilemiyor (ağ yok, "transport 'https' not allowed"); doğrulama komutu `CMakeLists.txt:14`'te düşer — bu ortam eksikliğinden kaynaklanıyor, kodla ilgisi yok.

## Risks and open questions

- `.gitmodules:7-10`'daki Eigen URL'si (`eigenteam/eigen-git-mirror`) arşivlenmiş/ölü bir mirror; `git submodule update` bu adımda kalıcı olarak başarısız olabilir. Çözüm: `ext/eigen` için `.gitmodules`'da URL'yi `https://gitlab.com/libeigen/eigen.git` (3.3 dalı) ile değiştirmek veya mevcut bir Eigen kopyasını `NANOGUI_EIGEN_INCLUDE_DIR` ile göstermek (`CMakeLists.txt:225-228` destekliyor). Diğer üç submodule erişilebilir GitHub depolarıdır.