# Lokales Trainingsstudio
Im Repository: `bash historical-map-test/start-training.sh`. Öffnet http://127.0.0.1:8766. Python 3.12 empfohlen. Beim ersten Start werden Python-Bibliotheken installiert; ResNet34-Gewichte werden beim ersten Training geladen. Training über PyTorch Metal/MPS (CPU-Fallback), kein CUDA, kein Qwen/FLUX.

1. Gemini API-Key in der lokalen Oberfläche eingeben, optional Kartenlegende hochladen.
2. Rechte zur Übermittlung der Karte und Verwendung der API-Ausgaben überprüfen und bestätigen. Der Dienst sendet Karten nur bei explizitem Start. Die Legende wird bei jeder Anfrage mitgesendet; ohne Datei gilt die integrierte Textlegende.
3. 50–100 Kacheln sammeln, zufällig oder als Raster innerhalb des selbst gewählten Ausschnitts. 512×512 Pixel, Zoom 18, vier Originalkacheln pro Beispiel; keine generativen Bilder. Gemini gibt Polygon-Koordinaten zurück, die lokal in exakt deckungsgleiche PNG-Klassenmasken gerastert werden. Bereits gültig annotierte Kacheln werden übersprungen. Das Ziel zählt alle vorhandenen gültigen Kacheln. Bei Fehlern gibt es keine erfundenen Labels.
4. Live-Vorschau anschauen, bei Bedarf Masken ergänzen oder prüfen. Unbekannt = 255 in der Klassenmaske; beim Training ignoriert. Keine manuelle Bearbeitung erforderlich, aber ungeprüfte Gemini-Masken sind keine Ground Truth.
5. Lokal trainieren: kleines U-Net mit vortrainiertem ResNet34, Standard-Batch 1 für Macs mit 16 GB. 20 Epochen als Einstieg. Räumlich gruppierter Validierungssplit soweit möglich; IoU misst Übereinstimmung mit den gespeicherten Masken, nicht unbedingt historische Genauigkeit.
6. Eigenes Kartenbild hochladen und lokal vorhersagen. Die resultierende Klassen- und Farbmaske haben die Originalabmessungen, auch bei überlappender Kachelverarbeitung. Modell und Daten liegen in `.local/segmentation-training/`. Die bestehende 3D-Rekonstruktion bleibt unverändert.

Kosten werden aus gemeldeten API-Tokens geschätzt (USD, ohne Steuern; kein verbindliches API-Abrechnungslimit). Fehlgeschlagene Anfragen ohne zurückgelieferte Token-Metadaten können dennoch kosten. Standardbudget 2 USD pro Lauf, API-Key wird nicht gespeichert. Aktuell Gemini 3.1 Flash-Lite, bei Verfügbarkeit des Modells im eigenen API-Projekt. Quoten, Preise und Nutzungsbedingungen können sich ändern. Prüfe die Bedingungen für übermittelte Kartendaten und Verwendung der Ausgaben zum Trainieren eines spezialisierten Modells.

Quelle: Bayerische Vermessungsverwaltung – www.geodaten.bayern.de (Uraufnahme, CC BY 4.0 laut Projektangabe). Kein Denkmal-Atlas.
