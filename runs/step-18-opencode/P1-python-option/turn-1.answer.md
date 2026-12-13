`intword(..., short=True)` desteği eklendi: `1.2M`, `3.4B`; varsayılan davranış aynı kaldı. `src/humanize/number.py:238`

Yeni `test_intword_short` testleri, tüm kısa sonekler ve taşma/özel değerler için eklendi; README ve docstring güncellendi.

Doctest ve manuel doğrulama geçti. Pytest/ruff/mypy çalıştırılamadı: ortamda yüklü değiller ve pip kurulumu ağ 403 hatasıyla engellendi.