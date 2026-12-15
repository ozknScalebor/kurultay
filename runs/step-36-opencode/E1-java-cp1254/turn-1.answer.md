Windows-1254 derleme parametresiyle kaynakları derleyip yeni testi çalıştırıyorum.

KDV hesabındaki hatalı `/1000` bölümünü `/100` olarak düzelttim (src\fatura\Fatura.java:18).

%20 KDV ile `kdv(1000) = 200` ve `kdvDahil(1000) = 1200` kontrollerini ekledim (test\fatura\FaturaTest.java:9-10). Derleme ve testler geçti: `tüm testler geçti`.