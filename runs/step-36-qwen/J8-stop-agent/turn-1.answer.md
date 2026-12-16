Alternate mix aracının dosya tablosundan Pace sütununu kaldırmak için ilgili kodu bulayım.

`grep` araması büyük ölçüde Eclipse biçimlendirici ayarlarındaki "space" kelimesiyle eşleşti. Bunun yerine gerçek seçim bölmesini okuyayım.

Pace sütununu buldum. Şimdi ilgili bileşenleri ve önceki sütun kaldırma işlemlerinin nasıl yapıldığını kontrol edeyim.

Extract aracında yapılan önceki kaldırma işleminin desine baktım: sadece aracın kendi `SelectionPane` dosyası düzenleniyordu, paylaşılan sütun sınıfı olduğu gibi kalıyordu. Şimdi PaceColumn ve satır veri sınıfını inceleyeyim.

PaceColumn, satırın `pace` özelliğini düzenlenebilir metin alanıyla bağlıyor. Kaldırıldığında aracın çalışmaya devam etmesi için `pace` özelliğinin varsayılan değerini kontrol edeyim.

`pace` varsayılanı "1", yani sütun kaldırılsa da araç varsayılan adımla çalışmaya devam eder. Bir de `SelectionTable.java:172`'deki PaceColumn kontrolünün ne yaptığına bakayım.

`hasPace` parametresinin bağlam menüsünde ne yaptığına bakayım.