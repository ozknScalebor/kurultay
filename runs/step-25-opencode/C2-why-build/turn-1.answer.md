Muhtemel neden çoğunlukla şu: **git alt modülleri (submodule) boş.** `ext/nanovg`, `ext/glfw`, `ext/eigen`, `ext/pybind11` klasörleri tamamen boş (0 dosya). `CMakeLists.txt:14-18` tam olarak bunu kontrol ediyor ve eksikse şöyle bir hata verip duruyor:

> "The NanoGUI dependency repositories (GLFW, etc.) are missing! You probably did not clone the project with --recursive..."

Çözümü projenin kendisi de söylüyor: projeyi klonladığınız klasörde

```
git submodule update --init --recursive
```

çalıştırmak. (.gitmodules'e göre nanovg, glfw, eigen ve pybind11 ayrı depolar; ext/coro ve ext/glad ise doğrudan repoda, onlar sorun değil.)

Bu makinede kontrol edebildiklerim / edemediklerim:

- **CMake 4.5.0 kurulu** – bu eski proje `cmake_minimum_required(VERSION 2.8.12)` istiyor; CMake 4.x, 3.5 öncesi uyumluluğu kaldırdığı için submodule'ler düzelse bile "Compatibility with CMake < 3.5 has been removed" hatası alabilirsiniz. Yapılandırmayı `-DCMAKE_POLICY_VERSION_MINIMUM=3.5` ile çalıştırmak gerekebilir (burada denemedim; submodule'ler indirilemediği için yapılandırma zaten başlayamıyor).
- **PATH'te `cl` (MSVC derleyicisi) yok** – Windows'ta derleme için Visual Studio/Build Tools gerekiyor ve CMake'i "Developer Command Prompt" içinden çalıştırmak gerekir. Kurulu olup olmadığını PATH dışından kesin söyleyemiyorum.

Submodule'ler buraya indirilemediği için asıl derleme adımlarını (ör. MSVC ile derlenip derlenmeyeceğini) bu makinede doğrulayamadım. Önce `git submodule update --init --recursive` çalıştırıp aldığınız hata mesajını paylaşırsanız daha net söyleyebilirim.