Projedeki test komutunu çalıştırıp sonucu raporlayacağım.

Test komutunu çalıştırmama izin vermediniz, bu yüzden projeyi derleyip testleri koşturamadım ve size geçerliliğini doğrulayamadığım bir sonuç söyleyemem. Sonucu görmek isterseniz, proje klasöründe (D:\a\_temp\run-work\java-siparis\java-siparis) şu komutu kendiniz çalıştırabilirsiniz:

```
javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest
```