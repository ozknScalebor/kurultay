Bu projedeki bağımlılıklar (submodule) eksik olduğu için derlenmiyor. `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` klasörleri boş; CMakeLists.txt:14-18 bunu kontrol edip şu hatayı verir:

```
The NanoGUI dependency repositories (GLFW, etc.) are missing!
You probably did not clone the project with --recursive...
```

Çözüm (kendi bilgisayarınızda):

```
git clone --recursive https://github.com/mitsuba-renderer/nanogui
```

ya da mevcut klasörde:

```
git submodule update --init --recursive
```

Not: submodule'ler bu ortamda indirilemediği için derlemenin sonrasını burada test edemedim; ayrıca CMake en az 2.8.12 ister ve Python eklentisi için bir Python kurulumu gerekir (isterseniz `-DNANOGUI_BUILD_PYTHON=OFF` ile kapatılabilir).