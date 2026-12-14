Tamamlandı. Son Değiştirme (`LongColumn.LAST_MODIFIED`) sütununu da kaldırdım:

- `ExtractSelectionPane.java:45` – tabloda artık sadece Yükleme, Ad ve Sayfalar sütunları var.
- Artık kullanılmayan `LongColumn` içeri aktarımı da silindi.

Değişen dosyayı JDK 25 ile `javac` kullanarak yeniden derledim; hatasız derlendi.