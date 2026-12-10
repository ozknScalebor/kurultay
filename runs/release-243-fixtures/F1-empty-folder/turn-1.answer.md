Klasör boş olduğu için araç ve testi sıfırdan yazdım; teslim edilen yalnızca gerçek proje dosyaları (throwaway dosya gerekmedi, doğrulama doğrudan test dosyasıyla yapıldı):

1. **average.py** — Komut satırından verilen sayıların ortalamasını yazan küçük araç.
   - `parse_numbers(args)`: bağımsız değişkenleri float'a çevirir; sayı olmayan bir değer varsa `ValueError` ("sayı değil: <değ>") fırlatır.
   - `average(numbers)`: `sum(numbers) / len(numbers)`; boş liste için "ortalama için en az bir say