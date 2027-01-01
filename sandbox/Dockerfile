FROM python:3.13-slim
RUN pip install --no-cache-dir numpy pandas matplotlib openpyxl xlsxwriter pypdf pillow python-docx python-pptx reportlab formulas \
 && useradd --uid 1000 --create-home assistant \
 && install -d -o root -g root -m 1733 /spaces && ln -s /run/assistant/current /workspace
# /spaces has a folder for every person. Nobody but root can list it, so a program cannot find the folders of others.
ENV HOME=/tmp MPLCONFIGDIR=/tmp/matplotlib PYTHONDONTWRITEBYTECODE=1 PYTHONNOUSERSITE=1
COPY server.py preview.py /opt/
USER 1000:1000
WORKDIR /opt
CMD ["python3", "/opt/server.py"]
