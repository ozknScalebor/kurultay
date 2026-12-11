Evet, seçim tablosunun unit testlerinde belirgin boşluklar var. Ancak değerlendirme, verilen proje bağlamındaki kırpılmış içeriğe dayanıyor; bu nedenle eksik sayısı veya sınıfın tüm davranışları kesin olarak doğrulanamıyor.

**Mevcut kapsam**

- `SelectionTableToolbarWithoutMoveTest`: `SelectionTableToolbar(MODULE, false)` kurulduğunda `AddButton` bulunurken `MoveUpButton` bulunmadığını doğruluyor.
- `SelectionTableWithoutDuplicateTest`: aynı dosyanın tabloya iki kez eklenmesinin engellendiğini doğruluyor.

Bu iki test, esas olarak bileşen varlığını ve tek bir iş kuralını kontrol ediyor; kullanıcı etkileşimlerinin sonuçlarını kapsamıyor.

**Öncelikli eksik testler**

1. **Toolbar’ın move yetenekli varyantı:** `SelectionTableToolbar(MODULE, true)` için `MoveUpButton`/`MoveDownButton` varlığı, tıklanınca satır sırasının değişmesi ve listenin başında/sonunda sınır durumlarında beklenen davranış.
2. **Buton eylemleri ve event sözleşmesi:** Ekleme, çıkarma, tümünü seçme ve seçimi kaldırma işlemlerinde ilgili event’in yayınlanması; event modülü ve payload’ının (hangi `PdfDocumentDescriptor`’ın etkilendiği) doğrulanması. `ClearEventStudioExtension` zaten kullanıldığı için bu assert’ler ek altyapı gerektirmiyor.
3. **Çoklu seçim:** Shift/Ctrl ile seçim, toplu silme ve seçim durumuna göre butonların etkin/pasif olması.
4. **Hata yolları:** Şifreli veya bozuk PDF eklenmesi, yükleme başarısızlığı ve hata sonrası tablonun/butonların durumu.
5. **Sıralama:** Kolon başlığıyla sıralama, sıralama yönünün değişmesi ve sıralama sonrasında seçimlerin korunup korunmadığı.
6. **Sürükle-bırak:** Dosya bırakıldığında eklenmesi ve geçersiz bırakmalarda tablonun değişmemesi.
7. **Yerelleştirme:** Buton ve başlık metinlerinin `i18n` kaynaklarıyla eşleşmesi.

Bunların içinde en yüksek getirili olanlar, **move yetenekli toolbar testi** ve **buton tıklaması → doğru event ve payload doğrulamasıdır**. Mevcut test iskeleti (`ApplicationExtension`, `FxRobot`, `ClearEventStudioExtension`) bunları yeni altyapı olmadan eklemeye uygundur.