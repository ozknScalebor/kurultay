## Bulgu

Proje **kod hatasından** değil, **eksik bağımlılıklardan** derlenmiyor. `.gitmodules`'un tanımladığı dört alt modül — `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` — bu kopyada boş; klon denemesi `fatal: transport 'https' not allowed` ile reddedildiği için getirilememişler. (`ext/coro` ve `ext/glad` alt modül değildir ve eksiksiz durur.)

Sonuç, derleme başlamadan `cmake` yapılandırmasında belli olur: `CMakeLists.txt:14-18`, `ext/glfw/src` yoksa bilinçli olarak `FATAL_ERROR` verir ("The NanoGUI dependency repositories (GLFW, etc.) are missing!"). Kapıyı aşsanız bile derleme düşer çünkü bağımlılıklar doğrudan kullanılıyor: `CMakeLists.txt:81` (`add_subdirectory(ext/glfw)`), `CMakeLists.txt:313` (`ext/nanovg/src/nanovg.c` derlenir), `common.h:28`/`glutil.h:16`/`serializer/sparse.h:16` (`<Eigen/...>`), `opengl.h:34-35` (`<GLFW/glfw3.h>`, `<nanovg.h>`), `CMakeLists.txt:461` + `python/*.cpp` (pybind11).

Depoda değiştirilecek bir kod yok; çözüm tamamen ortamsal.

## Hedef

Projeyi sizin ortamınızda derlenebilir hâle getirmek: dört alt modülü doğru commit'lerle getirmek.

## Adımlar

1. Ağ erişimi olan makinede proje kökünde: `git submodule update --init --recursive` (veya `git clone --recursive`). Sonra `ext/glfw/src`, `ext/eigen`, `ext/nanovg/src`, `ext/pybind11/include` dolu olmalı.
2. Linux derleme ön koşulları: `xorg-dev` (Xxf86vm/Xrandr/Xinerama/Xcursor/Xi — `CMakeLists.txt:250` bunlara bağlanıyor), OpenGL başlıkları, Python eklentisi isteniyorsa `python3-dev`.
3. Doğrulama: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`.
4. Alt modüller geldikten sonra çıkabilecek yeni hatalar ayrı görev olarak incelenmeli — mevcut sorunun kaynağı değil.

## Kontroller

- `cmake` artık "dependencies are missing" FATAL_ERROR'sı olmadan geçmeli; `nanovg.c`, GLFW ve örnekler (`example1`–`example4`, `example_icons`) derlenmeli; Python açıkken `nanogui-python` üretilmeli.

## Riskler

- Bu ortamda ağ kapalı olduğundan alt modüller burada getirilemedi ve doğrulama komutu çalıştırılamadı; ayrıca bu oturumda komut çalıştırma aracım bulunmuyor. Teşhis statük denetimlerle kesin.
- Depo 2017 dönemine ait: yaşlı pybind11 alt modülü çok yeni Python (3.10+) ile derlenmeyebilir; eski GLFW çatalı güncel dağıtımlarda küçük sorunlar çıkarabilir. Şimdilik spekülasyon; hata görülürse mesajıyla tekrar bakılır.