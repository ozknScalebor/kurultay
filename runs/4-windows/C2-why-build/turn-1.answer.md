## Finding
Derleme başlamadan önce **CMake yapılandırma (configure) adımı** düşüyor ve bunun nedeni neredeyse kesin olarak **eksik git submodule'leri**:

- `CMakeLists.txt:14-18` şunu kontrol ediyor:
  ```cmake
  if (NOT IS_DIRECTORY "${CMAKE_CURRENT_SOURCE_DIR}/ext/glfw/src")
    message(FATAL_ERROR "The NanoGUI dependency repositories (GLFW, etc.) are missing! "
      "You probably did not clone the project with --recursive. It is possible to recover "
      "by calling \"git submodule update --init --recursive\"")
  endif()
  ```
- Repo incelemesinde `ext/` altında `eigen/`, `glfw/`, `nanovg/`, `pybind11/` dizinleri **tamamen boş** görünüyor; içerik barındıran sadece `coro/` ve `glad/` (bunlar submodule değil, doğrudan repoya gömülü).
- `.gitmodules:1-14` dört submodule tanımlıyor: `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11`. Bunlar çekilmediği için dizinler boş kalıyor.
- Sonuç: `cmake -S . -B build` komutu satır 15'teki `FATAL_ERROR` ile hemen durur; tek derleme birimi bile derlenmez. Proje notlarında da "configure, `ext/glfw/src` yoksa `FATAL_ERROR` verir" ifadesi bu davranışı doğruluyor.

Kodda düzeltilecek bir şey yok — bu bir kurulum/checkout sorunu. Bu yüzden `status: no_change` ile bitiriyorum.

## Goal
Bağımlılıklar çekildikten sonra `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4` komutunun configure ve derleme aşamalarını geçmesi.

## Steps
Kod değişikliği yok; kullanıcı tarafında çalıştırılacak adımlar:

1. Repoyu klonladığınız dizinde: `git submodule update --init --recursive`
   - Bu, `.gitmodules` içindeki `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` içeriklerini doldurur.
   - Eğer `git clone` sırasında alındıysa ama yine boşsa, proxy/ssl sorunlarına karşı `git submodule update --init --recursive --progress` çıktısına bakın.
2. Doğrulama: `ext/glfw/src` dizini dolu olmalı (CMake'in kontrol ettiği yol tam olarak bu, `CMakeLists.txt:14`).
3. Ardından projenin komutunu çalıştırın:
   `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`

## Checks
- `dir ext\glfw\src` dolu bir dizin listelemeli.
- Configure çıktısında `The NanoGUI dependency repositories (GLFW, etc.) are missing!` satırı bir daha görünmemeli.
- Varsayılan seçeneklerle (`NANOGUI_BUILD_EXAMPLE/SHARED/PYTHON` hepsi ON) örnek uygulama, paylaşımlı kütüphane ve `nanogui-python` modülünün derlenmesi yeşil olmalı.

## Risks and open questions
- Submodule'ler çekildikten sonra Windows'ta çıkabilecek ikincil sorunlar:
  - Python binding'i (`NANOGUI_BUILD_PYTHON=ON` varsayılan) Python geliştirme başlıklarını ister; Python kurulmamışsa `-DNANOGUI_BUILD_PYTHON=OFF` ile atlanabilir.
  - Visual Studio gerekir (MSVC ≥ 2015); x64 derleme önerilir (32-bit'te Eigen hizalama bayrakları otomatik ekleniyor, `CMakeLists.txt:106-111`).
- Ben elimdeki araçlarla derlemeyi çalıştırabildiğim bir `run_command` komutu görmedim; bu yüzden doğrulama kullanıcı tarafında yapılmalı. Statik kanıt (boş `ext/` dizinleri ve `CMakeLists.txt:14-18` kontrolü) yeterince net.