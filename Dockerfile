FROM python:3.12

WORKDIR /app

RUN git clone --depth 1 https://github.com/wbarnha/kafka-python-ng.git /tmp/kpng \
    && echo '__version__ = "2.2.3"' > /tmp/kpng/kafka/version.py

ENV PYTHONPATH=/tmp/kpng:/app/condense-app
COPY condense-app/ /app/condense-app/

EXPOSE 8081
CMD ["sh", "-c", "python3 /app/condense-app/${APP_STAGE:-main}.py"]
