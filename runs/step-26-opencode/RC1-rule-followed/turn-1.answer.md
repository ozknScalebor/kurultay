The bug is integer division in `Kalem.tutar()`: `indirimYuzde / 100` is always 0, so the discount never applies (src\siparis\Kalem.java:26).

Hızlı bir kontrol ile sorudaki örnek senaryoyu doğrulamak için:

Düzeltildi: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi olduğu için indirim hep sıfır çıkıyordu; `100.0` ile bölerek düzelttim (src\siparis\Kalem.java:26). Mevcut testler geçiyor ve senin örneğin doğru sonucu veriyor: 19,90 TL × 3, %15 indirim → 50,75 TL.

QA ekibine not: test/ klasöründe satır indirimini deneyen test yok (ör. 19,90 × 3 %15 → 50,75). Bu senaryo için bir test eklemenizi öneririm.