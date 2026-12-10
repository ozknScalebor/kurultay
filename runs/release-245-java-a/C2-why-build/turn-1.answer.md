## Bulgu

Proje derlenmiyor çünkü **git submodule bağımlılıkları eksik** — bu bir kod hatası değil, eksik çekim (checkout) sorunu. Kesin kanıtlar:

- `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` dizinleri mevcut ama **tamamen boş** (dizin listeleme bunu doğruladı). `.gitmodules` (1–13. satırlar) bu dördünü submodule olarak tanımlıyor. Buna karşılık `ext/glad` ve `ext/coro` dolu ve derlenebilir durumda.
- `CMakeLists.txt:14-18`, `ext/glfw/src` yoksa `FATAL_ERROR` veriyor: *"The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive. It is possible to recover by calling \"git submodule update --init --recursive\""*. Yani derleme daha **configure** aşamasında, hiçbir kaynak dosyası derlenmeden duruyor.

## Çözüm planı (kod değişikliği yok)

1. Proje kökünde: `git submodule update --init --recursive` (veya projeyi `git clone --recursive` ile alın).
2. Linux önkoşulları: `sudo apt-get install cmake xorg-dev libglu1-mesa-dev` (+ Python eklentisi isteniyorsa `python3-dev`).
3. Doğrulama: `cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build --config Debug -j 4`
4. İhtiyaç yoksa: `-DNANOGUI_BUILD_PYTHON=OFF` ve/veya `-DNANOGUI_BUILD_EXAMPLE=OFF`; ancak Eigen/NanoVG/GLFW her durumda zorunlu.

## Risk / doğrulanamayan kısım

- `.gitmodules:9` içindeki Eigen URL'i (`eigenteam/eigen-git-mirror.git`) GitHub'dan kaldırılmış bir yansıdır; submodule adımı bu depoda "repository not found" verebilir. Böyle olursa `.gitmodules`'daki `ext/eigen` URL'ini canlı bir Eigen deposuna (ör. `https://gitlab.com/libeigen/eigen.git`) çevirip adımı tekrarlamak gerekir. Bu buradan doğrulanamadı.
- Submodule kodları bu ortamda bulunamadığından (ağ kısıtı, çekme denemesi yasak) derleme komutu burada **hiç çalıştırılamadı**; teşhis yukarıdaki kanıtlardan kesin, ancak submodule'ler geldikten sonra derlemenin temiz geçtiği yalnızca kullanıcının makinesinde doğrulanabilir.