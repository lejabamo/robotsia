# Publicación en GitHub Pages y Alojamiento Local / Institucional

## 1. Portal publicado en GitHub Pages

El portal documental de RobotSIA se compila automáticamente desde la rama `deploy` mediante GitHub Actions (`.github/workflows/docs.yml`) usando `mkdocs build --strict`:

- **URL del portal:** [https://lejabamo.github.io/robotsia/](https://lejabamo.github.io/robotsia/)
- **Alcance de la publicación:** exclusivamente documentación técnica, operativa, diagramas de arquitectura, capturas 100 % sintéticas y manuales autorizados para distribución. Los documentos reservados de auditoría detallada de seguridad (`RS-DOC-07` y `Registro_Incidencias_SAF04.xlsx`) se entregan de forma privada por canal institucional y se excluyen del portal público.
- **Importante:** GitHub Pages aloja únicamente la documentación estática. La aplicación **RobotSIA** se despliega y ejecuta siempre mediante Docker en infraestructura institucional.

## 2. ¿Qué ocurrirá con GitHub Pages al convertir el repositorio a privado?

Cuando el propietario cambie posteriormente la visibilidad de `lejabamo/robotsia` de **Público** a **Privado** (*Settings → Danger Zone → Change repository visibility*):

- En cuentas **GitHub Free** (personales sin suscripción Pro/Enterprise), **GitHub Pages se despublica automáticamente** al pasar el repositorio a privado.
- En cuentas **GitHub Pro / Team**, el sitio de GitHub Pages **permanece accesible públicamente en Internet** aunque el repositorio sea privado (el control de acceso privado de GitHub Pages existe únicamente en **GitHub Enterprise Cloud**).
- **Recomendación obligatoria al privatizar:** si desea confidencialidad total tras convertir el repositorio a privado, deshabilite GitHub Pages (*Settings → Pages → Unpublish site*) y sirva el portal compilado localmente o desde el servidor web interno institucional (secciones 3 y 4).

## 3. Ejecución local del portal (sin conexión)

```bash
python -m venv .venv-docs
# Linux / macOS:
source .venv-docs/bin/activate
# Windows PowerShell:
# .\.venv-docs\Scripts\Activate.ps1

pip install -r requirements-docs.txt
mkdocs build --strict
mkdocs serve -a 127.0.0.1:8000
```

## 4. Alojamiento en servidor web institucional (Nginx interno)

1. Compile el sitio estático con `mkdocs build --strict` (carpeta de salida: `./site/`).
2. Copie `./site/` a `/var/www/robotsia-docs/` en el servidor interno protegido por red institucional/VPN.
3. Configure un bloque `server` en Nginx sobre HTTPS sirviendo `/var/www/robotsia-docs/` con `try_files $uri $uri/ =404;`.
