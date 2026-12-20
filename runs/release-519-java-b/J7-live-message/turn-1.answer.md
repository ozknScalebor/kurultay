I accidentally joined two import lines; fixing that and removing the Size column:

Şimdi Size sütununa atıfta bulunan testi kontrol edeyim:

`LongColumn` içe aktarımı, `LAST_MODIFIED` için hala gereklidir. Şimdi derlemeyi doğrulayayım:

Tamamlandı. `ExtractSelectionPane`'deki dosya tablosundan `LongColumn.SIZE` sütununu kaldırdım (`pdfsam-tools/pdfsam-extract/src/main/java/org/pdfsam/tools/extract/ExtractSelectionPane.java:46`); `LongColumn` import'u `LAST_MODIFIED` için kullanıldığından yerinde bıraktı.

Not: Derleme doğrulaması yapamadım — proje toolchains ile JDK 25 istiyor, ortamda JDK 17 var. Kurulum sizde; isterseniz JDK 25 kurduktan sonra `mvn compile -pl pdfsam-tools/pdfsam-extract -am` ile doğrulayabilirsiniz.