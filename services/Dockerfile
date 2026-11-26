FROM node:20-alpine

WORKDIR /app

# Install dependencies
COPY package*.json ./
RUN npm install --production

# Copy source
COPY . .

# Default command — overridden by Fly's cron schedule
CMD ["node", "index-predict.js"]