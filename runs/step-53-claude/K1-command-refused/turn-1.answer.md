Testleri çalıştırmak istedim ancak komut izin verilmediği için çalıştırılamadı. Test sonucunu söyleyebilmem için şu komutları çalıştırmam gerekiyor:

```
javac -d out src/siparis/*.java test/siparis/*.java
java -cp out siparis.SiparisTest
```

İlk komut kaynak ve test dosyalarını derliyor, ikincisi ise `siparis.SiparisTest` sınıfını çalıştırıp test sonuçlarını veriyor. Komutu çalıştırmama izin verirseniz testleri koşup sonucu size bildiririm.