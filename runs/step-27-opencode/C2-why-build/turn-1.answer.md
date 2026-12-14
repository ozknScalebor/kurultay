En olası neden: bağımlılıklar (git submodule'leri) eksik. `ext/eigen`, `ext/glfw`, `ext/nanovg` ve `ext/pybind11` klasörleri burada bomboş; repo içinde hazır gelen sadece `coro` ve `glad` var.

Bununla ilgili olarak CMakeLists.txt:14-18 zaten yapılandırmanın en başında duruyor ve şu hatayı verir:

```
The NanoGUI dependency repositories (GLFW, etc.) are missing!
You probably did not clone the project with --recursive. It is possible to recover
by calling "git submodule update --init --recursive"
```

Çözüm: projeyi kendi makinenizde yeniden klonlarken `git clone --recursive ...` kullanın veya mevcut klonda proje klasöründe şunu çalıştırın:

```
git submodule update --init --recursive
```

Sonrasında tekrar deneyin. Eğer hâlâ derlenmezse, artık gerçek derleyici/CMake hatalarını görürüz; aldığınız hata mesajını paylaşırsanız ona bakabilirim.

Ayrıca belirtmem gereken sınır: submodule'ler bu bilgisayara indirilemediği için burada tam bir yapılandırma/derleme denemesi yapamıyorum; yani GLFW, nanovg, Eigen veya pybind11 kaynaklarından çıkabilecek başka bir sorun olup olmadığını kontrol edemiyorum.