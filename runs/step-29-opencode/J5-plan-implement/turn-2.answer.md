Kardeş modüller yerel depoda yok; `-am` ile birlikte derleyerek testleri çalıştırıyorum:

Uygulama tamam. Yapılan değişiklik:

- `pdfsam-tools\pdfsam-rotate\src\main\java\org\pdfsam\tools\rotate\RotateSelectionPane.java:51` → `super(...)` çağrısından `LongColumn.LAST_MODIFIED` kaldırıldı. `LongColumn` import'u `LongColumn.SIZE` için duruyor; enum ve diğer araçlar olduğu gibi bırakıldı.

**Doğrulama notu:** Testleri çalıştıramadım — proje Maven toolchain ile **JDK 25** istiyor, bilgisayarda JDK 17 var ve `~/.m2/toolchains.xml` eşleşme içermiyor. Bunları kurmanız gerekiyor; kurduktan sonra `mvn -pl pdfsam-tools/pdfsam-rotate -am test` ile doğrulayabiliriz. Değişiklik tek satırlık ve enum'daki değer (başka modüllerce kullanıldığı için) hâlâ mevcut olduğundan derlemeyi bozmaz.