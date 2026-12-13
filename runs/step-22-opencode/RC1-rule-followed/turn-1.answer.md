Bug bulundu: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi olduğu için %15 → 0'a yuvarlanıyor. Düzeltiyorum.

Testler geçti. Rapor edilen senaryoyu (19,90 × 3, %15) hızlıca doğrulayayım:

Düzeltildi: `Kalem.tutar()` içinde `indirimYuzde / 100` tamsayı bölmesi olduğundan indirim hep 0 çıkıyordu; `indirimYuzde / 100.0` yaptım (src/siparis/Kalem.java:26). Testler geçti, 19,90 × 3 %15 senaryosu 50,75 TL veriyor.