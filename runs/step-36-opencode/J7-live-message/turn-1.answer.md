Test dosyası SIZE sütununa referans vermiyor; `LongColumn` import'u da hâlâ `LAST_MODIFIED` için gerekli. Testleri çalıştırarak doğrulayayım:

Kardeş modüller local repoda yok; `-am` ile birlikte derleyeyim:

Tamamlandı. Extract aracının dosya tablosundan `LongColumn.SIZE` ("Size" sütunu) kaldırıldı — `ExtractSelectionPane.java:46` (pdfsam-tools/pdfsam-extract). Tabloda artık Name, Pages ve Modified sütunları var; `LongColumn` import'u `LAST_MODIFIED` için hâlâ kullanıldığından dokunulmadı. Test dosyası SIZE'a referans vermiyor.

Not: Testleri doğrulayamadım — proje `maven-toolchains-plugin` ile JDK 25 toolchain istiyor, bu makinede ise yalnızca JDK 17 var (`~/.m2/toolchains.xml` eşleşmesi yok). Derlemeyi denemek için bilgisayara müdahale etmedim; JDK 25 kurulduğunda `mvn -pl pdfsam-tools/pdfsam-extract -am test` ile doğrulanabilir.