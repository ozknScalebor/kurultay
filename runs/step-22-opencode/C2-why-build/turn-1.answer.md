Derlenmemesinin en olası nedeni: **git alt modülleri (submodule) eksik.**

Kontrol ettim, `ext/` klasöründe şunlar tamamen boş: `glfw`, `nanovg`, `eigen`, `pybind11`. Proje bunları derleme bağımlılığı olarak kullanıyor; `CMakeLists.txt:14-18` satırında `ext/glfw/src` yoksa doğrudan hata verip duruyor:

```
The NanoGUI dependency repositories (GLFW, etc.) are missing!
You probably did not clone the project with --recursive.
```

Çözüm (proje klasöründe):

```
git submodule update --init --recursive
```

Sonra tekrar CMake ile yapılandırıp derleyin. Windows'ta ayrıca `NANOGUI_BUILD_PYTHON` seçeneği için Python ve pybind11 gerekebilir; Python eklentisini istemiyorsanız `-DNANOGUI_BUILD_PYTHON=OFF` ile kapatabilirsiniz.

Not: Alt modüllerin kodu bu klasörde bulunmadığı için derlemenin kendisini burada çalıştırıp doğrulayamadım; yalnızca eksiklik ve CMake'in bu konudaki hatasını teyit edebildim.