## Finding
Sorun kodda değil; **git alt modülleri (submodule) indirilmemiş** ve CMake bu yüzden daha "derleme" aşamasına gelmeden duruyor. Kanıtlar:

- `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri **tamamen boş** (dizin listesi: "Empty or not found"); buna karşın `ext/coro` ve `ext/glad` gerçekte mevcut.
- `CMakeLists.txt:14-18` bu durumda kasıtlı olarak durur:
  ```cmake
  if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
    message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ... git submodule update --init --recursive")
  ```
  Yani gördüğünüz hata büyük ihtimalle "The NanoGUI dependency repositories (GLFW, etc.) are missing!" FATAL_ERROR'ı — `cmake -S . -B build` komutu zaten configure aşamasında düşüyor, hiçbir `.cpp` derlenmiyor.
- İkincil bir tuzak: `.gitmodules:9` içinde `ext/eigen` için `https://github.com/eigenteam/eigen-git-mirror.git` adresi yazılı — bu mirror **artık yok/erişilemez** (bu kopyada klon denemesi `fatal: transport 'https' not allowed` ile başarısız oldu). Dolayısıyla düz `git submodule update --init --recursive` bile eigen adımında takılabilir.
- Ek bağımlılıklar: Linux'ta `xorg-dev`, `libglu1-mesa-dev` (GLFW derlemesi için) ve Python bağlamaları açıksa `python3-dev` başlıkları gerekir (`CMakeLists.txt:446` `find_package(PythonLibsNew)`). `python/py_doc.h` repoda mevcut olduğu için libclang yalnızca `mkdoc` hedefinde gerekir, sıradan derlemede gerekmez.

## Goal
Projede kod değişikliği yok; amaç eksik bağımlılıkları geri getirip `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` komutunun uçtan uca çalışmasını sağlamak.

## Steps
1. **`.gitmodules` içindeki ölü Eigen adresini düzeltin** (`ext/eigen` satırı, `.gitmodules:9`): URL'yi `https://gitlab.com/libeigen/eigen.git` yapın (bu dönemdeki nanogui için Eigen **3.3.7** etiketi bilinen-iyi sürümdür), ardından `git submodule sync` çalıştırın. Alternatif: Eigen'i elle indirip `-DNANOGUI_EIGEN_INCLUDE_DIR=<yol>` verin — `CMakeLists.txt:225-227` bu değişken set edilmişse `ext/eigen`'a hiç bakmaz.
2. **Alt modülleri getirin:** `git submodule update --init --recursive`. Sonrasında `ext/glfw/src`, `ext/nanovg/src`, `ext/pybind11/tools`, `ext/eigen/Eigen` dizinlerinin dolu olduğunu kontrol edin.
3. **Linux sistem bağımlılıklarını kurun:** `sudo apt-get install cmake xorg-dev libglu1-mesa-dev python3-dev` (Fedora'da dnf karşılıkları; bkz. `docs/compilation.rst`).
4. **Yapılandırın ve derleyin:** `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`. Python bağlamaları gerekmiyorsa `-DNANOGUI_BUILD_PYTHON=OFF` ile Python başlık gereksinimini de devre dışı bırakabilirsiniz.

## Checks
- Configure artık `FATAL_ERROR` vermeden bitmeli; `build/` altında `libnanogui` + `example1..4` + `nanogui-python` hedefleri oluşmalı.
- Duman testi: `build/example1` çalıştırılıp pencere açılıyor mu bakılır (kod tarafında değişiklik olmadığı için başka test gerekmez).

## Risks and open questions
- **Burada doğrulanamadı:** Bu kopyada ağ kısıtı (https transport yok) nedeniyle alt modüller getirilemiyor; dolayısıyla "derleme başarılı" sonucu bu ortamdan kanıtlanamadı. Adım 1-4'ün kendi makinenizde çalıştırılması gerekiyor.
- Eğer sizin makinenizde alt modüller zaten doluysa ve hata başka bir yerdeyse (ör. `python3-dev` eksik, `Unsupported compiler -- pybind11 requires C++11 support!`, GL/GLU başlıkları yok), gördüğünüz hata mesajını paylaşırsanız tanıyı daraltabilirim.