FROM python:3.12

WORKDIR /app

RUN git clone --depth 1 https://github.com/wbarnha/kafka-python-ng.git /tmp/kpng \
    && echo '__version__ = "2.2.3"' > /tmp/kpng/kafka/version.py

ENV PYTHONPATH=/tmp/kpng
COPY condense-app/main.py /app/main.py

EXPOSE 8081
CMD ["python3", "/app/main.py"]
