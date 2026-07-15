FROM node:20-bookworm-slim

# Install system dependencies
# aapt: to extract APK badging info
# android-tools-adb: local adb client (optional but good for debugging and command line connection/port-forwarding)
# unzip: to extract icons from APK files
# curl/wget: to download scrcpy-server jar
RUN apt-get update && apt-get install -y \
    aapt \
    android-tools-adb \
    unzip \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Set up working directory
WORKDIR /app

# Download scrcpy-server.jar v2.0
RUN curl -L -o /app/scrcpy-server.jar https://github.com/Genymobile/scrcpy/releases/download/v2.0/scrcpy-server-v2.0 && \
    chmod 644 /app/scrcpy-server.jar

# Copy package files and install production dependencies
COPY package.json ./
RUN npm install --only=production

# Copy source code
COPY index.js ./

# Create directory for public assets and uploads
RUN mkdir -p /app/public/icons /tmp/uploads && \
    chmod 777 /app/public/icons /tmp/uploads

# Expose port
EXPOSE 8080

# Run server
CMD ["node", "index.js"]
