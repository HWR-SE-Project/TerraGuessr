# Diagrammbeschreibung: Anwendungsfalldiagramm (TerraGuessr)
 
## 1 Überblick und Systemgrenze
 
Das UML-Anwendungsfalldiagramm zeigt aus Sicht der beteiligten Akteure, was die Webanwendung **TerraGuessr** im Wesentlichen leisten soll. Das große Rechteck markiert die Systemgrenze: Innerhalb liegen die zwölf Anwendungsfälle, die das System anbietet, außerhalb stehen die fünf externen Akteure.
 
## 2 Akteure und Generalisierungsbeziehungen
 
Links stehen die vier menschlichen Primärakteure. Sie sind über Generalisierungen miteinander verbunden (durchgezogener Pfeil mit geschlossener, hohler Dreiecksspitze, der auf den allgemeineren Akteur zeigt). Akteure stehen in der UML für **Rollen** und nicht für konkrete Personen. Ein und dieselbe Person kann also je nach Situation mehrere Rollen einnehmen.
 
* **Spieler** ist der allgemeine Basisakteur für alle, die TerraGuessr nutzen.
* **Lobby-Host** ist ein spezieller **Spieler**, unterschieden nach der Rolle in einer Mehrspieler-Sitzung. Er erbt alle Anwendungsfälle eines Spielers und kümmert sich zusätzlich um die Organisation der Mehrspieler-Lobby, egal ob die Person dabei als Gast oder als registrierter Spieler unterwegs ist.
* **Gast** ist ein spezieller **Spieler**, unterschieden nach dem Authentifizierungsstatus: Er ist nicht angemeldet. Er erbt alle allgemeinen Spiel-, Lern- und Anpassungsfunktionen und kann außerdem ein neues Benutzerkonto anlegen.
* **Registrierter Spieler** ist das Gegenstück dazu: Er ist mit einem TerraGuessr-Benutzerkonto authentifiziert. Er erbt alle grundlegenden Spiel-, Lern- und Anpassungsfunktionen und kann zusätzlich die kontogebundenen Analyse-, Historien- und Verwaltungsfunktionen nutzen.
Weil **Gast** und **Registrierter Spieler** zwei getrennte (disjunkte) Spezialisierungen von **Spieler** sind, ist sauber abgebildet, dass bereits Registrierte den Anwendungsfall **Benutzerkonto registrieren** nicht erben. Das reine Anmelden (*Login*) ist bewusst kein eigener Anwendungsfall, denn nach gängigen UML-Modellierungsrichtlinien bringt es für sich allein keinen primären fachlichen Mehrwert. Stattdessen gilt es als Authentifizierungs-Vorbedingung der Rolle **Registrierter Spieler** (bzw. wird im Rahmen der Sitzungs- und Kontoverwaltung behandelt).
 
Rechts steht mit der **Externen Wetter-API** ein sekundärer Systemakteur, dargestellt als Rechteck (Klassifikator) mit dem Schlüsselwort `«actor»`. TerraGuessr greift beim Anwendungsfall **Spielrunde spielen** auf sie zu, um aktuelle Wetterdaten für den jeweiligen Zielort abzufragen.
 
## 3 Anwendungsfälle der Akteure
 
Der **Spieler** ist direkt mit fünf Anwendungsfällen verbunden, die allen offenstehen, ob mit oder ohne Konto:
 
* **Einzelspieler-Modus spielen** und **An Mehrspieler-Match teilnehmen** sind die beiden zentralen Spielmodi. Im Einzelspieler-Modus wählt man vor Spielbeginn den Schwierigkeitsgrad (*Leicht*, *Mittel* oder *Schwer*) und die Rundenanzahl. Im Mehrspieler-Match tritt man einer bestehenden Lobby bei und spielt die Runden synchron gegen die anderen.
* Über **Interaktives Tutorial absolvieren** lernt man in geführten Übungsrunden die Spielmechanik: Wetterdaten deuten, Ort auswählen, Tipp abgeben sowie die Berechnung von Distanz und Punkten.
* Mit **Explorer-Avatar gestalten** passt man das Aussehen des eigenen 3D-Avatars an.
* Über **Spieleinstellungen anpassen** nimmt man persönliche Einstellungen der Anwendung vor.
Darüber hinaus haben die spezialisierten Akteure eigene Anwendungsfälle:
 
* Der **Lobby-Host** kann zusätzlich die **Mehrspieler-Lobby verwalten**: die gemeinsame Lobby anlegen und konfigurieren, Schwierigkeitsgrad und Rundenanzahl verbindlich für alle festlegen, das Match starten und die Lobby schließen.
* Der **Gast** kann zusätzlich ein **Benutzerkonto registrieren**, um künftig als **Registrierter Spieler** zu spielen.
* Der **Registrierte Spieler** hat drei weitere, an das Konto gebundene Anwendungsfälle:
    * **Spielverlauf einsehen:** gespeicherte Partien mit Zielorten, abgegebenen Tipps, Distanzen und Punktzahlen abrufen, einschließlich der Match-Replay-Kartenansicht.
    * **Spielerstatistiken auswerten:** zusammengefasste Leistungskennzahlen analysieren, z. B. nach Zeitraum, Spielmodus und Schwierigkeitsgrad.
    * **Benutzerkonto verwalten:** Anmelde- und Profildaten (Anzeigename, Passwort, E-Mail-Adresse) pflegen oder das Konto dauerhaft löschen.
Spielt ein Registrierter Spieler einen der beiden geerbten Spielmodi, werden die Ergebnisse außerdem automatisch für sechs Monate im Konto archiviert und seine Avatar- und Spieleinstellungen mit dem Konto synchronisiert.
 
## 4 `«include»`-Beziehungen
 
Beide Spielmodi durchlaufen denselben verpflichtenden Kernablauf. Damit er nicht doppelt modelliert wird (und das Diagramm trotzdem nicht in lauter Einzelschritte zerfällt, also keine funktionale Dekomposition entsteht), binden **Einzelspieler-Modus spielen** und **An Mehrspieler-Match teilnehmen** den Anwendungsfall **Spielrunde spielen** per `«include»` ein. Die gestrichelten Pfeile mit offener Spitze zeigen vom einbindenden zum eingebundenen Anwendungsfall.
 
Zu diesem Rundenablauf gehört: einen zufälligen Zielort bereitstellen, der bis zum Rundenende geheim bleibt; die aktuellen Wetterdaten über die **Externe Wetter-API** abrufen; einen Ort auf der Karte oder aus einer Auswahlliste wählen; den Tipp nach dem Best-of-N-Prinzip abgeben; schließlich Haversine-Distanz und Punktzahl auswerten und den Zielort auflösen.
 
## 5 `«extend»`-Beziehung
 
**Zusatzdaten freischalten** ist eine optionale Erweiterung des normalen Rundenablaufs: Die spielende Person löst sie selbst aus, und sie ist an eine Bedingung geknüpft. Dargestellt ist das als `«extend»`-Beziehung zu **Spielrunde spielen** (gestrichelter Pfeil mit offener Spitze vom erweiternden zum Basis-Anwendungsfall).
 
* **Erweiterungspunkt:** *Zusatzdaten angefordert*. Er steht, wie in UML 2.5 vorgesehen, im Abschnitt *extension points* innerhalb von **Spielrunde spielen**, durch eine horizontale Linie abgetrennt.
* **Bedingung:** `[Zusatzdaten sind gesperrt UND Spieler fordert Freischaltung an]`. Sie steht in einer Notiz an der Erweiterungsbeziehung.
Die Erweiterung greift also nur, wenn die zusätzlichen Hinweis- und Wetterdaten im gewählten Schwierigkeitsgrad (*Mittel* oder *Schwer*) zu Rundenbeginn gesperrt sind **und** die spielende Person sie aktiv freischalten will. Das kostet auf *Mittel* 100 Punkte und auf *Schwer* eine Zeitstrafe von 20 Sekunden.