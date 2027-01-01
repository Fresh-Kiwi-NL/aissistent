# The Playwright version must be the same as playwright-core in server/package.json.
FROM mcr.microsoft.com/playwright:v1.66.1-noble
RUN npm install -g --no-audit --no-fund playwright@1.66.1
COPY config.json /etc/browser.json
USER pwuser
WORKDIR /home/pwuser
EXPOSE 3000
CMD ["playwright", "launch-server", "--browser", "chromium", "--config", "/etc/browser.json"]
