Tamamlandı. `ExtractSelectionPane.java:45-46` dosyasındaki tablo kolonlarından `LongColumn.SIZE` kaldırıldı, art kullanılmayan import da silindi. Tabloda artık: yükleme, Name, Pages, Modified.

Not: Derlemeyi doğrulayamadım – proje Maven build'inde JDK 25 toolchain istiyor ama bilgisayarda yalnızca JDK 17 var; `~/.m2/toolchains.xml` kurulumu bilgisayara dokunmayı gerektirdiğinden yapmadım.