# Interface web (React + Vite) servie par nginx, avec l'API relaiée sur le même origin.
# Non validé sur ce poste (Docker absent) — voir ARCHITECTURE.md « Preuves et limites ».
FROM node:22-alpine AS build
WORKDIR /app
ARG VITE_API_BASE=/api/v1
ENV VITE_API_BASE=$VITE_API_BASE
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN npm run build

FROM nginx:1.27-alpine AS runtime
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
