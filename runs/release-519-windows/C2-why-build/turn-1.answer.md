En olası neden: **git submodule'leri eksik.** `ext/glfw`, `ext/nanovg`, `ext/eigen`, `ext/pybind11` klasörleri boş (repo `--recursive` olmadan klonlanmış). CMakeLists.txt:14-18'de bu durum bilinçli olarak kontrol ediliyor ve CMake yapılandırmayı şu hatayla durduruyor:

```
The NanoGUI dependency repositories (GLFW, etc.) are missing!
You probably did not clone the project with --recursive. It is possible to recover
by calling "git submodule update --init --recursive"
```

Çözüm (internet erişimi olan kendi bilgisayarınızda):

```
git submodule update --init --recursive
```

`ext/coro` ve `ext/glad` bu submodule'ler değil, depoda mevcut; sorun yok.

Not: Bu bilgisayarda da submodule'ler indirilemediği için derlemeyi çalıştırıp başka bir hatanın olup olmadığını doğrulayamadım — yukarıdaki düzeltmeden sonra da hata alırsanız, hata çıktısını paylaşın bakabilirim.