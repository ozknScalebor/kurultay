Projenin belirtilen Windows-1254 derleme komutuyla derleyip testleri çalıştırıyorum; bu komut aynı zamanda kaynak dosyaların kodlama uyumluluğunu doğrular.

Kaynakların Windows-1254 içeriğinin ve CRLF satır sonlarının korunduğunu, konsol çıktısındaki karakter bozulmasının dosyadan kaynaklanmadığını Python ile doğruluyorum.

Python komutunda lambda listesi 3 elemanlı sarmaladığı için 2 değişkene açılmaya çalışınca hata verdi; kontrolü daha açık bir betik komutuyla yeniden çalıştırıyorum.

Karmaşık tek satırlık komut tırnak kaçışları yüzünden başarısız oldu; doğrulamayı geçici dizinde küçük bir Python betiğiyle yapıyorum.

Düzeltildi: `src/fatura/Fatura.java:18` artık `%20` KDV için doğru oranı kullanıyor (`/100`).

Regresyon testi eklendi: `test/fatura/FaturaTest.java:9` — 1000 TL net + %20 KDV = 1200 TL.

Derleme ve testler başarılı; dosyalar Windows-1254 kodlama ve CRLF satır sonlarıyla korundu.