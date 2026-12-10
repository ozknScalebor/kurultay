## Finding

Derlenmemenin sebebi kod değil, eksik bağımlılıklar — ve bunlardan biri standart yolla geri getirilemiyor:

1. **Submodule'ler boş.** Bu kopyada `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri boş (git submodule'leri çekilmemiş; bu ortamda fetch de engellendi). CMake bunu bilinçli olarak yakalayıp durduruyor — `CMakeLists.txt:14-18`:
   ```cmake
   if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
     message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! ...")
   ```
   Bu, gördüğün hatayla birebir örtüşüyor (seçiminle doğrulandı).
2. **Eigen'in submodule URL'si ölü.** `.gitmodules:9` yansısına işaret ediyor: `https://github.com/eigenteam/eigen-git-mirror.git` — bu GitHub deposu artık yok (Eigen resmî GitLab'a taşındı). Yani `git submodule update --init --recursive` GLFW/NanoVG/pybind11 için çalışır ama **Eigen adımında başarısız olur**.
3. Küçük not: pybind11'i kullanmayacağın için onu çekmene gerek kalmıyor; ayrıca CMake 4.x kullanıyorsan `cmake_minimum_required(VERSION 2.8.12)` (`CMakeLists.txt:1`) ikinci bir engel çıkarabilir — komutlar bunu da telafi ediyor.

## Goal

Bağımlılıklar tam hale gelmeli ve proje `-DNANOGUI_BUILD_PYTHON=OFF` ile uyarısız derlenip çalışır olmalı. Tek depo değişikliği `.gitmodules`'da tek satırlık URL düzeltmesi.

## Steps

1. **`.gitmodules:9` — Eigen URL'sini canlı yansıya çevir:** `url = https://github.com/eigenteam/eigen-git-mirror.git` → `url = https://gitlab.com/libeigen/eigen.git` (`shallow = true` kalsın; başka değişiklik yok).
2. **Gerekli submodule'leri çek** (pybind11 hariç, Python eklentisi kapatılacak): `git submodule update --init ext/nanovg ext/glfw ext/eigen`
3. **Configure:** `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug -DNANOGUI_BUILD_PYTHON=OFF -DCMAKE_POLICY_VERSION_MINIMUM=3.5`
4. **Derle:** `cmake --build build --config Debug -j 4` (MSVC ≥ 2015; `/W4` uyarıları normaldir).
5. **Doğrula:** `build` altındaki `example1.exe`'yi çalıştır — pencere açılıyorsa kütüphane sağlam (`NANOGUI_BUILD_EXAMPLE` varsayılan ON, `CMakeLists.txt:26,424-438`).

## Checks

- 3-4. adımların komutları hatasız bitmeli; FATAL_ERROR bir daha görünmemeli.
- `example1`…`example4` hedefleri bağlanmalı (bağlantı hatası eksik GLFW/NanoVG objelerine işaret eder).
- **Burada doğrulanamayan:** submodule dizinleri boş ve ağ erişimi kapalı olduğundan configure/derleme bu ortamda çalıştırılamadı; adımlar senin makinende doğrulanmalı.

## Risks and open questions

- **Eigen kayıt SHA'sı:** submodule eski yansıya kilitli bir SHA taşır; `fatal: reference is not a tree` çıkarsa yedek çözüm: Eigen'i elle `ext/eigen` içine almak (3.3.x) veya `-DNANOGUI_EIGEN_INCLUDE_DIR=...` ile dış klasör göstermek (`CMakeLists.txt:225-228`).
- **CMake sürümü:** `CMAKE_POLICY_VERSION_MINIMUM=3.5` yalnızca o configure için geçerlidir; kalıcı çözüm istersen `CMakeLists.txt:1`'i `VERSION 3.5` yapmak tek satırlık güvenli alternatif ama zorunlu değil.
- **İleride Python bindings istenirse:** gömülü pybind11 eski (2.2 çağı); Python 3.10+ ile derleme hatası riski var — o zaman ayrı plan gerekir.