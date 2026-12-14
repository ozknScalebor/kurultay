Komutu çalıştırma izni verilmediği için testleri çalıştıramadım. Başka bir yöntemle ilerlemek de mümkün değil — test sonucunu ancak shell komutu çalıştırarak görebilirim.

Durumu özetleyeyim:

- **Çalıştırmak istediğim komut:** `javac -d out src/siparis/*.java test/siparis/*.java && java -cp out siparis.SiparisTest` (proje talimatlarında belirtilen derleme + test komutu)
- **Sonuç:** İzin verilmediği için derleme ve testler çalıştırılamadı; test sonucunu bildiremiyorum.

İsterseniz komutu tekrar çalıştırmama izin verin, testleri çalıştırıp sonucunu (hangi testler geçti/kaldı, varsa hata mesajları dahil) size bildireyim.